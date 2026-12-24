/**
 * CARDANGO Trade & Escrow System Service
 * 100% PostgreSQL via Supabase (`public.trades` and `public.trade_listings`).
 * Zero local JSON files or pre-seeded static listings.
 */

const crypto = require('crypto');
const nodemailer = require('nodemailer');
const {
  getTransporter,
  resolveSafeEmail,
  getAdminRecipientEmail,
  sendAdminNotification
} = require('./lib/mailer');

function formatCurrency(val) {
  if (!val) return '₹0';
  return '₹' + Number(val).toLocaleString('en-IN');
}

function renderListingEmail({ card, baseUrl }) {
  const title = card.card_name || card.cardName || card.title;
  const img = card.image || card.image_url;
  const price = card.card_price != null ? card.card_price : (card.cardPrice || 0);
  return `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background: #0b1320; color: #f1f5f9; margin: 0; padding: 24px; }
      .container { max-width: 600px; margin: 0 auto; background: #131d2e; border: 1px solid #1e293b; border-radius: 20px; overflow: hidden; box-shadow: 0 20px 40px rgba(0,0,0,0.5); }
      .header { background: linear-gradient(135deg, #0284c7 0%, #0369a1 100%); padding: 24px; text-align: center; }
      .badge { display: inline-block; background: rgba(255,255,255,0.2); color: #fff; font-size: 11px; font-weight: 800; letter-spacing: 0.08em; padding: 4px 12px; border-radius: 9999px; text-transform: uppercase; margin-bottom: 8px; }
      .title { color: #ffffff; font-size: 22px; font-weight: 900; margin: 0; }
      .content { padding: 32px 24px; text-align: center; }
      .intro { font-size: 15px; color: #cbd5e1; line-height: 1.5; margin-bottom: 20px; }
      .card-preview { background: #1e293b; border-radius: 16px; padding: 20px; display: inline-block; max-width: 280px; margin: 10px auto 24px; border: 1px solid #334155; }
      .card-img { width: 100%; max-height: 240px; object-fit: contain; border-radius: 12px; margin-bottom: 12px; background: #0f172a; }
      .btn { display: inline-block; background: #0284c7; color: #ffffff !important; font-size: 14px; font-weight: 800; padding: 14px 32px; border-radius: 12px; text-decoration: none; box-shadow: 0 4px 15px rgba(2, 132, 199, 0.4); }
      .footer { border-top: 1px solid #1e293b; padding: 20px 24px; text-align: center; font-size: 12px; color: #64748b; }
    </style>
  </head>
  <body>
    <div class="container">
      <div class="header">
        <span class="badge">3D P2P TRADE WHEEL</span>
        <h1 class="title">⚡ Card Listed for Trade!</h1>
      </div>
      <div class="content">
        <p class="intro">
          Congratulations!<br>
          Your card <strong>${title}</strong> is now live on the CARDANGO 3D Trade Wheel and open for peer-to-peer swap offers.
        </p>
        <div class="card-preview">
          <span style="font-size: 10px; font-weight: 800; color: #38bdf8; text-transform: uppercase; display: block; margin-bottom: 8px;">Active on 3D Wheel</span>
          <img src="${img}" alt="${title}" class="card-img" />
          <div style="font-size: 15px; font-weight: 800; color: #ffffff;">${title}</div>
          <div style="font-size: 13px; font-weight: 700; color: #34d399; margin-top: 4px;">${formatCurrency(price)}</div>
        </div>
        <div>
          <a href="${baseUrl}/trade.html" class="btn">View on 3D Trade Wheel ↗</a>
        </div>
      </div>
      <div class="footer">
        CARDANGO Vault Escrow Protocol • Trade Safe &amp; Mint Rare
      </div>
    </div>
  </body>
  </html>
  `;
}

function renderProposalEmailToOwner({ trade, acceptUrl, declineUrl }) {
  return `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background: #0b1320; color: #f1f5f9; margin: 0; padding: 24px; }
      .container { max-width: 600px; margin: 0 auto; background: #131d2e; border: 1px solid #1e293b; border-radius: 20px; overflow: hidden; box-shadow: 0 20px 40px rgba(0,0,0,0.5); }
      .header { background: linear-gradient(135deg, #0284c7 0%, #0369a1 100%); padding: 24px; text-align: center; }
      .badge { display: inline-block; background: rgba(255,255,255,0.2); color: #fff; font-size: 11px; font-weight: 800; letter-spacing: 0.08em; padding: 4px 12px; border-radius: 9999px; text-transform: uppercase; margin-bottom: 8px; }
      .title { color: #ffffff; font-size: 22px; font-weight: 900; margin: 0; }
      .content { padding: 32px 24px; }
      .intro { font-size: 15px; color: #cbd5e1; line-height: 1.5; margin-bottom: 24px; }
      .cards-grid { display: table; width: 100%; margin-bottom: 24px; }
      .card-col { display: table-cell; width: 48%; vertical-align: top; background: #1e293b; border-radius: 16px; padding: 16px; text-align: center; }
      .card-spacer { display: table-cell; width: 4%; text-align: center; vertical-align: middle; font-size: 20px; color: #38bdf8; font-weight: bold; }
      .card-img { width: 100%; max-height: 220px; object-fit: contain; border-radius: 12px; background: #0f172a; margin-bottom: 12px; }
      .card-tag { font-size: 10px; font-weight: 800; text-transform: uppercase; padding: 2px 8px; border-radius: 6px; display: inline-block; margin-bottom: 6px; }
      .tag-receive { background: #065f46; color: #34d399; }
      .tag-give { background: #1e3a8a; color: #93c5fd; }
      .card-title { font-size: 14px; font-weight: 800; color: #f8fafc; margin-bottom: 4px; }
      .card-price { font-size: 13px; font-weight: 700; color: #38bdf8; }
      .details-box { background: #0f172a; border-radius: 12px; padding: 16px; margin-bottom: 24px; border: 1px solid #1e293b; }
      .btn-container { text-align: center; margin: 32px 0 16px; }
      .btn-accept { display: inline-block; background: #0284c7; color: #ffffff !important; font-size: 14px; font-weight: 800; padding: 14px 32px; border-radius: 12px; text-decoration: none; margin-right: 12px; box-shadow: 0 4px 15px rgba(2, 132, 199, 0.4); }
      .btn-decline { display: inline-block; background: #334155; color: #cbd5e1 !important; font-size: 14px; font-weight: 700; padding: 14px 24px; border-radius: 12px; text-decoration: none; }
      .footer { border-top: 1px solid #1e293b; padding: 20px 24px; text-align: center; font-size: 12px; color: #64748b; }
    </style>
  </head>
  <body>
    <div class="container">
      <div class="header">
        <span class="badge">CARDANGO ESCROW TRADE</span>
        <h1 class="title">⚔️ New Swap Proposal Received</h1>
      </div>
      <div class="content">
        <p class="intro">
          Hello <strong>${trade.owner_name}</strong>,<br>
          Collector <strong>${trade.proposer_name}</strong> (<a href="mailto:${trade.proposer_email}" style="color:#38bdf8;">${trade.proposer_email}</a>) has proposed a card swap with you through the CARDANGO Escrow Vault!
        </p>
        <div class="cards-grid">
          <div class="card-col">
            <span class="card-tag tag-receive">You Receive</span>
            <img src="${trade.offered_card_image}" alt="${trade.offered_card_title}" class="card-img" />
            <div class="card-title">${trade.offered_card_title}</div>
            <div class="card-price">${formatCurrency(trade.offered_card_price)}</div>
          </div>
          <div class="card-spacer">⇄</div>
          <div class="card-col">
            <span class="card-tag tag-give">You Give</span>
            <img src="${trade.target_card_image}" alt="${trade.target_card_title}" class="card-img" />
            <div class="card-title">${trade.target_card_title}</div>
            <div class="card-price">${formatCurrency(trade.target_card_price)}</div>
          </div>
        </div>
        <div class="details-box">
          <div style="font-size: 12px; color: #94a3b8; font-weight: 700; margin-bottom: 6px;">PROPOSAL DETAILS:</div>
          <div style="font-size: 13px; color: #e2e8f0; margin-bottom: 4px;"><strong>Trade ID:</strong> ${trade.id}</div>
          ${trade.cash_sweetener > 0 ? `<div style="font-size: 13px; color: #34d399; margin-bottom: 4px;"><strong>Cash Sweetener Added:</strong> +${formatCurrency(trade.cash_sweetener)}</div>` : ''}
          ${trade.note ? `<div style="font-size: 13px; color: #cbd5e1; margin-top: 8px;"><strong>Note from ${trade.proposer_name}:</strong> <em>"${trade.note}"</em></div>` : ''}
        </div>
        <div class="btn-container">
          <a href="${acceptUrl}" class="btn-accept">✅ Accept &amp; Confirm Swap</a>
          <a href="${declineUrl}" class="btn-decline">✕ Decline</a>
        </div>
      </div>
      <div class="footer">
        CARDANGO Vault Escrow Protocol • Protected with 100% Authenticity Guarantee
      </div>
    </div>
  </body>
  </html>
  `;
}

function renderProposalEmailToProposer({ trade, viewUrl }) {
  return `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background: #0b1320; color: #f1f5f9; margin: 0; padding: 24px; }
      .container { max-width: 600px; margin: 0 auto; background: #131d2e; border: 1px solid #1e293b; border-radius: 20px; overflow: hidden; box-shadow: 0 20px 40px rgba(0,0,0,0.5); }
      .header { background: linear-gradient(135deg, #0284c7 0%, #0369a1 100%); padding: 24px; text-align: center; }
      .badge { display: inline-block; background: rgba(255,255,255,0.2); color: #fff; font-size: 11px; font-weight: 800; letter-spacing: 0.08em; padding: 4px 12px; border-radius: 9999px; text-transform: uppercase; margin-bottom: 8px; }
      .title { color: #ffffff; font-size: 22px; font-weight: 900; margin: 0; }
      .content { padding: 32px 24px; }
      .intro { font-size: 15px; color: #cbd5e1; line-height: 1.5; margin-bottom: 24px; }
      .btn { display: inline-block; background: #0284c7; color: #ffffff !important; font-size: 14px; font-weight: 800; padding: 14px 28px; border-radius: 12px; text-decoration: none; }
      .footer { border-top: 1px solid #1e293b; padding: 20px 24px; text-align: center; font-size: 12px; color: #64748b; }
    </style>
  </head>
  <body>
    <div class="container">
      <div class="header">
        <span class="badge">ESCROW PENDING</span>
        <h1 class="title">🛡️ Trade Proposal Sent to Escrow</h1>
      </div>
      <div class="content">
        <p class="intro">
          Hello <strong>${trade.proposer_name}</strong>,<br>
          Your proposal to swap <strong>${trade.offered_card_title}</strong> for <strong>${trade.target_card_title}</strong> has been created and delivered to <strong>${trade.owner_name}</strong>.
        </p>
        <div style="background: #0f172a; border-radius: 12px; padding: 16px; margin-bottom: 24px; border: 1px solid #1e293b;">
          <div style="font-size: 13px; color: #e2e8f0; margin-bottom: 4px;"><strong>Trade Proposal ID:</strong> ${trade.id}</div>
          <div style="font-size: 13px; color: #e2e8f0; margin-bottom: 4px;"><strong>Target Card:</strong> ${trade.target_card_title} (${formatCurrency(trade.target_card_price)})</div>
          <div style="font-size: 13px; color: #e2e8f0; margin-bottom: 4px;"><strong>Your Offered Card:</strong> ${trade.offered_card_title} (${formatCurrency(trade.offered_card_price)})</div>
          ${trade.cash_sweetener > 0 ? `<div style="font-size: 13px; color: #34d399;"><strong>Cash Adjustment:</strong> +${formatCurrency(trade.cash_sweetener)}</div>` : ''}
          <div style="font-size: 13px; color: #38bdf8; margin-top: 8px;"><strong>Status:</strong> Awaiting Owner Response</div>
        </div>
        <div style="text-align: center; margin: 28px 0 12px;">
          <a href="${viewUrl}" class="btn">View Trade on CARDANGO</a>
        </div>
      </div>
      <div class="footer">
        CARDANGO Vault Escrow Protocol • Trade ID ${trade.id}
      </div>
    </div>
  </body>
  </html>
  `;
}

function renderConfirmedEmail({ trade, recipientName, wonCardTitle, wonCardImage, wonCardPrice }) {
  return `
  <!DOCTYPE html>
  <html>
  <head>
    <meta charset="utf-8">
    <style>
      body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background: #0b1320; color: #f1f5f9; margin: 0; padding: 24px; }
      .container { max-width: 600px; margin: 0 auto; background: #131d2e; border: 1px solid #1e293b; border-radius: 20px; overflow: hidden; box-shadow: 0 20px 40px rgba(0,0,0,0.5); }
      .header { background: linear-gradient(135deg, #059669 0%, #047857 100%); padding: 24px; text-align: center; }
      .badge { display: inline-block; background: rgba(255,255,255,0.2); color: #fff; font-size: 11px; font-weight: 800; letter-spacing: 0.08em; padding: 4px 12px; border-radius: 9999px; text-transform: uppercase; margin-bottom: 8px; }
      .title { color: #ffffff; font-size: 22px; font-weight: 900; margin: 0; }
      .content { padding: 32px 24px; text-align: center; }
      .card-preview { background: #1e293b; border-radius: 16px; padding: 20px; display: inline-block; max-width: 280px; margin: 20px auto; }
      .card-img { width: 100%; max-height: 240px; object-fit: contain; border-radius: 12px; margin-bottom: 12px; }
      .footer { border-top: 1px solid #1e293b; padding: 20px 24px; text-align: center; font-size: 12px; color: #64748b; }
    </style>
  </head>
  <body>
    <div class="container">
      <div class="header">
        <span class="badge">TRADE COMPLETED</span>
        <h1 class="title">🎉 Trade Confirmed &amp; Vault Swapped!</h1>
      </div>
      <div class="content">
        <p style="font-size: 16px; color: #cbd5e1;">
          Congratulations <strong>${recipientName}</strong>!<br>
          The peer-to-peer card swap for <strong>Trade ${trade.id}</strong> has been confirmed and verified in Supabase PostgreSQL.
        </p>
        <div class="card-preview">
          <div style="font-size: 11px; font-weight: 800; color: #34d399; text-transform: uppercase; margin-bottom: 6px;">New Card in Your Collection</div>
          <img src="${wonCardImage}" alt="${wonCardTitle}" class="card-img" />
          <div style="font-size: 15px; font-weight: 800; color: #ffffff;">${wonCardTitle}</div>
          <div style="font-size: 13px; font-weight: 700; color: #38bdf8;">${formatCurrency(wonCardPrice)}</div>
        </div>
      </div>
      <div class="footer">
        CARDANGO Vault Escrow Protocol • Thank you for trading safely!
      </div>
    </div>
  </body>
  </html>
  `;
}

function toSafeCardId(val) {
  if (val === null || val === undefined || val === '') return null;
  const n = Number(val);
  return Number.isSafeInteger(n) ? n : null;
}

const TradesService = {
  /** Create a new Trade Proposal directly in Supabase PostgreSQL + notify parties + notify Admin. */
  async createTradeProposal({ supabase, payload, baseUrl }) {
    const tradeId = 'TRD-' + Date.now().toString(36).toUpperCase() + '-' + Math.random().toString(36).substring(2, 6).toUpperCase();
    const token = crypto.randomBytes(16).toString('hex');

    const trade = {
      id: tradeId,
      proposer_id: payload.proposer_id || 'usr_proposer',
      proposer_name: (payload.proposer_name || 'Cardango Collector').trim(),
      proposer_email: (payload.proposer_email || '').trim().toLowerCase(),
      owner_id: payload.owner_id || 'usr_owner',
      owner_name: (payload.owner_name || 'Vault Trader').trim(),
      owner_email: (payload.owner_email || '').trim().toLowerCase(),
      target_card_id: toSafeCardId(payload.target_card_id),
      target_card_title: payload.target_card_title || 'Untitled Card',
      target_card_image: payload.target_card_image || '',
      target_card_price: Number(payload.target_card_price || 0),
      offered_card_id: toSafeCardId(payload.offered_card_id),
      offered_card_title: payload.offered_card_title || 'Custom Offered Card',
      offered_card_image: payload.offered_card_image || '',
      offered_card_price: Number(payload.offered_card_price || 0),
      cash_sweetener: Number(payload.cash_sweetener || 0),
      note: (payload.note || '').trim(),
      status: 'pending',
      confirmation_token: token,
      created_at: new Date().toISOString(),
      confirmed_at: null
    };

    if (!trade.proposer_email || !trade.owner_email) {
      throw new Error('Both proposer_email and owner_email are required to initiate an Escrow Trade proposal.');
    }

    const { error } = await supabase.from('trades').insert([trade]);
    if (error) {
      throw new Error('Supabase PostgreSQL trade insert failed: ' + error.message);
    }

    // Dispatch emails
    const emailPreviews = [];
    const targetOwnerEmail = resolveSafeEmail(trade.owner_email);
    const targetProposerEmail = resolveSafeEmail(trade.proposer_email);
    const adminEmail = getAdminRecipientEmail().toLowerCase();

    try {
      const { transporter } = await getTransporter();
      const acceptUrl = `${baseUrl}/trade.html?tradeAction=accept&id=${trade.id}&token=${token}`;
      const declineUrl = `${baseUrl}/trade.html?tradeAction=decline&id=${trade.id}&token=${token}`;
      const viewUrl = `${baseUrl}/trade.html?viewTrade=${trade.id}`;

      const ownerInfo = await transporter.sendMail({
        from: process.env.SMTP_FROM || `"CARDANGO Escrow" <${process.env.SMTP_USER || 'escrow@cardango.com'}>`,
        to: targetOwnerEmail,
        subject: `⚔️ Trade Proposal: ${trade.proposer_name} wants your ${trade.target_card_title}!`,
        html: renderProposalEmailToOwner({ trade, acceptUrl, declineUrl })
      });
      const ownerPreview = nodemailer.getTestMessageUrl(ownerInfo);
      if (ownerPreview) emailPreviews.push({ recipient: targetOwnerEmail, type: 'owner_proposal', url: ownerPreview });

      const proposerInfo = await transporter.sendMail({
        from: process.env.SMTP_FROM || `"CARDANGO Escrow" <${process.env.SMTP_USER || 'escrow@cardango.com'}>`,
        to: targetProposerEmail,
        subject: `🛡️ Trade Proposal Sent: Your offer for ${trade.target_card_title} is in Escrow`,
        html: renderProposalEmailToProposer({ trade, viewUrl })
      });
      const proposerPreview = nodemailer.getTestMessageUrl(proposerInfo);
      if (proposerPreview) emailPreviews.push({ recipient: trade.proposer_email, type: 'proposer_receipt', url: proposerPreview });
    } catch (mailErr) {
      console.error('[TradesService] Email dispatch error:', mailErr.message);
    }

    // Notify Admin if Admin isn't already one of the resolved recipients
    if (adminEmail && targetOwnerEmail.toLowerCase() !== adminEmail && targetProposerEmail.toLowerCase() !== adminEmail) {
      sendAdminNotification({
        subject: `⚔️ New Trade Happening on CARDANGO (${trade.id})`,
        heading: 'Live Trade Proposal Started',
        bodyHtml: `
          <p><strong>${trade.proposer_name}</strong> (${trade.proposer_email}) offered <strong>${trade.offered_card_title}</strong> for <strong>${trade.target_card_title}</strong> owned by <strong>${trade.owner_name}</strong> (${trade.owner_email}).</p>
          <p>Trade ID: <code>${trade.id}</code> • Status: <strong>pending</strong></p>
        `,
        actionUrl: `${baseUrl}/admin.html`,
        actionLabel: 'View Live Trades in Admin Console'
      });
    }

    return { trade, savedInSupabase: true, emailPreviews };
  },

  async getTrade(tradeId, supabase) {
    const { data, error } = await supabase.from('trades').select('*').eq('id', tradeId).single();
    if (error) {
      if (error.code === 'PGRST116') return null;
      throw new Error(error.message);
    }
    return data || null;
  },

  async listTrades({ email, supabase }) {
    let query = supabase.from('trades').select('*').order('created_at', { ascending: false }).limit(100);
    if (email) {
      const clean = String(email).trim().toLowerCase();
      query = query.or(`owner_email.eq.${clean},proposer_email.eq.${clean}`);
    }
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return Array.isArray(data) ? data : [];
  },

  async acceptTrade({ tradeId, token, supabase, baseUrl }) {
    const trade = await this.getTrade(tradeId, supabase);
    if (!trade) throw new Error('Trade proposal not found');
    if (trade.status === 'confirmed') {
      return { trade, alreadyConfirmed: true, message: 'This trade has already been confirmed.' };
    }
    if (trade.status === 'declined') {
      throw new Error('This trade proposal was already declined.');
    }
    if (token && trade.confirmation_token && token !== trade.confirmation_token) {
      throw new Error('Invalid confirmation security token.');
    }

    const now = new Date().toISOString();
    const { data: updated, error } = await supabase
      .from('trades')
      .update({ status: 'confirmed', confirmed_at: now })
      .eq('id', tradeId)
      .select()
      .single();

    if (error) throw new Error('Failed updating trade in Supabase: ' + error.message);

    const confirmedTrade = updated || { ...trade, status: 'confirmed', confirmed_at: now };
    const emailPreviews = [];
    const targetOwnerEmail = resolveSafeEmail(confirmedTrade.owner_email);
    const targetProposerEmail = resolveSafeEmail(confirmedTrade.proposer_email);
    const adminEmail = getAdminRecipientEmail().toLowerCase();

    try {
      const { transporter } = await getTransporter();
      const ownerInfo = await transporter.sendMail({
        from: process.env.SMTP_FROM || `"CARDANGO Escrow" <${process.env.SMTP_USER || 'escrow@cardango.com'}>`,
        to: targetOwnerEmail,
        subject: `🎉 Trade Confirmed! You acquired ${confirmedTrade.offered_card_title}`,
        html: renderConfirmedEmail({
          trade: confirmedTrade,
          recipientName: confirmedTrade.owner_name,
          wonCardTitle: confirmedTrade.offered_card_title,
          wonCardImage: confirmedTrade.offered_card_image,
          wonCardPrice: confirmedTrade.offered_card_price
        })
      });
      const op = nodemailer.getTestMessageUrl(ownerInfo);
      if (op) emailPreviews.push({ recipient: targetOwnerEmail, url: op });

      const propInfo = await transporter.sendMail({
        from: process.env.SMTP_FROM || `"CARDANGO Escrow" <${process.env.SMTP_USER || 'escrow@cardango.com'}>`,
        to: targetProposerEmail,
        subject: `🎉 Trade Accepted! You acquired ${confirmedTrade.target_card_title}`,
        html: renderConfirmedEmail({
          trade: confirmedTrade,
          recipientName: confirmedTrade.proposer_name,
          wonCardTitle: confirmedTrade.target_card_title,
          wonCardImage: confirmedTrade.target_card_image,
          wonCardPrice: confirmedTrade.target_card_price
        })
      });
      const pp = nodemailer.getTestMessageUrl(propInfo);
      if (pp) emailPreviews.push({ recipient: confirmedTrade.proposer_email, url: pp });
    } catch (err) {
      console.warn('[TradesService] Confirmation email dispatch error:', err.message);
    }

    if (adminEmail && targetOwnerEmail.toLowerCase() !== adminEmail && targetProposerEmail.toLowerCase() !== adminEmail) {
      sendAdminNotification({
        subject: `✅ Trade Completed on CARDANGO (${confirmedTrade.id})`,
        heading: 'Trade Confirmed in Escrow',
        bodyHtml: `<p><strong>${confirmedTrade.proposer_name}</strong> and <strong>${confirmedTrade.owner_name}</strong> confirmed trade <code>${confirmedTrade.id}</code> (${confirmedTrade.offered_card_title} ⇄ ${confirmedTrade.target_card_title}).</p>`,
        actionUrl: baseUrl ? `${baseUrl}/admin.html` : null
      });
    }

    return {
      trade: confirmedTrade,
      success: true,
      message: 'Trade accepted! Both collectors have been notified and the card swap is confirmed.',
      emailPreviews
    };
  },

  async declineTrade({ tradeId, token, supabase, baseUrl }) {
    const trade = await this.getTrade(tradeId, supabase);
    if (!trade) throw new Error('Trade proposal not found');
    if (trade.status === 'confirmed') {
      throw new Error('Cannot decline a trade that was already confirmed.');
    }
    if (token && trade.confirmation_token && token !== trade.confirmation_token) {
      throw new Error('Invalid confirmation security token.');
    }

    const { data: updated, error } = await supabase
      .from('trades')
      .update({ status: 'declined' })
      .eq('id', tradeId)
      .select()
      .single();

    if (error) throw new Error('Failed declining trade in Supabase: ' + error.message);

    const declinedTrade = updated || { ...trade, status: 'declined' };
    sendAdminNotification({
      subject: `✕ Trade Declined (${declinedTrade.id})`,
      heading: 'Trade Proposal Declined',
      bodyHtml: `<p>Trade <code>${declinedTrade.id}</code> (${declinedTrade.offered_card_title} ⇄ ${declinedTrade.target_card_title}) was declined.</p>`,
      actionUrl: baseUrl ? `${baseUrl}/admin.html` : null
    });

    return { trade: declinedTrade, success: true, message: 'Trade proposal declined.' };
  },

  async sendTradeListingEmail({ card, userEmail, baseUrl }) {
    try {
      const { transporter } = await getTransporter();
      const targetEmail = resolveSafeEmail(userEmail);
      if (!targetEmail) return;

      return await transporter.sendMail({
        from: process.env.SMTP_FROM || `"CARDANGO Escrow" <${process.env.SMTP_USER || 'escrow@cardango.com'}>`,
        to: targetEmail,
        subject: `⚡ Card Listed for Trade: ${card.card_name || card.cardName}!`,
        html: renderListingEmail({ card, baseUrl })
      });
    } catch (err) {
      console.warn('[TradesService] Listing email notice:', err.message);
    }
  },

  /** Add a card to PostgreSQL `public.trade_listings` (replaces trade_listings.json). */
  async addTradeListing(supabase, listing) {
    const row = {
      card_id: toSafeCardId(listing.cardId),
      card_name: String(listing.cardName || '').trim(),
      card_price: Number(listing.cardPrice || 0),
      card_price_eth: Number(listing.cardPriceEth || 0),
      image: String(listing.image || ''),
      trader_name: (listing.traderName || 'Verified Collector').trim(),
      trader_email: (listing.traderEmail || 'collector@cardango.com').trim().toLowerCase(),
      trader_role: (listing.traderRole || 'Vault Verified • Uploader').trim()
    };

    try {
      if (row.card_id != null) {
        await supabase.from('trade_listings').delete().eq('card_id', row.card_id);
      }
      const { data, error } = await supabase.from('trade_listings').insert([row]).select().single();
      if (error) {
        console.warn('[TradesService] trade_listings insert notice:', error.message);
        return row;
      }
      return data || row;
    } catch (err) {
      console.warn('[TradesService] addTradeListing notice:', err.message);
      return row;
    }
  },

  async removeTradeListing(supabase, cardId, cardName) {
    try {
      if (cardId != null && /^\d+$/.test(String(cardId))) {
        await supabase.from('trade_listings').delete().eq('card_id', Number(cardId));
      }
      if (cardName && String(cardName).trim()) {
        await supabase.from('trade_listings').delete().ilike('card_name', String(cardName).trim());
      }
    } catch (err) {
      console.warn('[TradesService] removeTradeListing notice:', err.message);
    }
  },

  /** Fetch live Trade Wheel listings purely from PostgreSQL (`public.trade_listings`). */
  async getTradeListings(supabase) {
    const { data, error } = await supabase
      .from('trade_listings')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(50);

    if (error) {
      console.warn('[TradesService] trade_listings query notice:', error.message);
      return [];
    }

    return (data || []).map(row => ({
      cardId: row.card_id || row.id,
      cardName: row.card_name,
      cardPrice: Number(row.card_price || 0),
      cardPriceEth: Number(row.card_price_eth || 0),
      image: row.image,
      traderName: row.trader_name,
      traderEmail: row.trader_email,
      traderRole: row.trader_role
    }));
  }
};

module.exports = TradesService;
