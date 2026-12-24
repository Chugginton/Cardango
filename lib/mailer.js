/**
 * lib/mailer.js
 * Shared Nodemailer transporter & Admin email notification helpers.
 */

const nodemailer = require('nodemailer');

let cachedTransporter = null;
let isEthereal = false;

async function getTransporter() {
  if (cachedTransporter) return { transporter: cachedTransporter, isEthereal };

  if (process.env.SMTP_USER && process.env.SMTP_PASS) {
    const cleanPass = String(process.env.SMTP_PASS || '').replace(/\s+/g, '');
    const user = String(process.env.SMTP_USER || '').trim();
    const isGmail = (process.env.SMTP_HOST || '').includes('gmail') || user.includes('@gmail.com');

    if (isGmail) {
      cachedTransporter = nodemailer.createTransport({
        service: 'gmail',
        connectionTimeout: 6000,
        greetingTimeout: 6000,
        socketTimeout: 8000,
        auth: { user, pass: cleanPass }
      });
      console.log('[CARDANGO Mail] Connected to Gmail SMTP for:', user);
    } else {
      cachedTransporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST || 'smtp.gmail.com',
        port: Number(process.env.SMTP_PORT || 587),
        secure: process.env.SMTP_SECURE === 'true',
        connectionTimeout: 6000,
        greetingTimeout: 6000,
        socketTimeout: 8000,
        auth: { user, pass: cleanPass }
      });
      console.log('[CARDANGO Mail] Using configured SMTP server:', process.env.SMTP_HOST);
    }
    isEthereal = false;
    return { transporter: cachedTransporter, isEthereal };
  }

  try {
    const testAccount = await nodemailer.createTestAccount();
    cachedTransporter = nodemailer.createTransport({
      host: testAccount.smtp.host,
      port: testAccount.smtp.port,
      secure: testAccount.smtp.secure,
      auth: { user: testAccount.user, pass: testAccount.pass }
    });
    isEthereal = true;
    console.log('[CARDANGO Mail] Ethereal inbox initialized:', testAccount.user);
    return { transporter: cachedTransporter, isEthereal };
  } catch (err) {
    cachedTransporter = nodemailer.createTransport({ jsonTransport: true });
    isEthereal = false;
    return { transporter: cachedTransporter, isEthereal };
  }
}

function resolveSafeEmail(email) {
  const fallback = (process.env.ADMIN_EMAIL || process.env.SMTP_USER || 'doshikeval26@gmail.com').trim();
  if (!email) return fallback;
  const clean = String(email).trim().toLowerCase();
  if (
    clean.endsWith('.test') ||
    clean.endsWith('@cardango.com') ||
    clean.endsWith('@example.com') ||
    clean === 'collector@cardango.com' ||
    clean === 'usr_collector'
  ) {
    return fallback;
  }
  return String(email).trim();
}

function getAdminRecipientEmail() {
  return (process.env.ADMIN_EMAIL || process.env.SMTP_USER || '').trim();
}

async function sendAdminNotification({ subject, heading, bodyHtml, actionUrl, actionLabel = 'Open Admin Console' }) {
  const adminEmail = getAdminRecipientEmail();
  if (!adminEmail) return;

  try {
    const { transporter } = await getTransporter();
    const html = `
      <!DOCTYPE html>
      <html>
      <body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background:#f0f9ff; padding:24px; color:#0f172a;">
        <div style="max-width:560px; margin:0 auto; background:#ffffff; border-radius:16px; border:1px solid #bae6fd; overflow:hidden;">
          <div style="background:#0284c7; color:#ffffff; padding:18px 24px;">
            <div style="font-size:11px; letter-spacing:2px; font-weight:800; text-transform:uppercase; opacity:0.9;">CARDANGO ADMIN ALERT</div>
            <h2 style="margin:6px 0 0; font-size:18px;">${heading}</h2>
          </div>
          <div style="padding:20px 24px; font-size:13px; line-height:1.6;">
            ${bodyHtml}
            ${actionUrl ? `
            <div style="margin-top:20px;">
              <a href="${actionUrl}" style="display:inline-block; background:#0f172a; color:#ffffff; text-decoration:none; font-weight:700; font-size:12px; padding:10px 18px; border-radius:10px;">
                ${actionLabel} →
              </a>
            </div>` : ''}
          </div>
        </div>
      </body>
      </html>
    `;
    await transporter.sendMail({
      from: process.env.SMTP_FROM || `"CARDANGO Vault" <${process.env.SMTP_USER || adminEmail}>`,
      to: adminEmail,
      subject,
      html
    });
  } catch (err) {
    console.warn('[CARDANGO Mail] Admin notification notice:', err.message);
  }
}

module.exports = {
  getTransporter,
  resolveSafeEmail,
  getAdminRecipientEmail,
  sendAdminNotification
};
