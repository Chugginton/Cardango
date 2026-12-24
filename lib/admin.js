/**
 * lib/admin.js
 * Admin authentication & authorization helpers:
 *   1. Admin email login (ADMIN_EMAIL from .env, usable on Render or localhost)
 *   2. Admin key login (ADMIN_KEY from .env, usable on Render or localhost)
 *   3. 1-click localhost laptop claim (loopback requests only)
 */

const crypto = require('crypto');

const EPHEMERAL_FALLBACK_KEY = crypto.randomBytes(24).toString('hex');

function getAdminKey() {
  return (process.env.ADMIN_KEY || '').trim() || EPHEMERAL_FALLBACK_KEY;
}

function getAdminEmail() {
  return (process.env.ADMIN_EMAIL || process.env.SMTP_USER || '').trim().toLowerCase();
}

function isAdminEmail(email) {
  const adminEmail = getAdminEmail();
  if (!adminEmail || !email) return false;
  return String(email).trim().toLowerCase() === adminEmail;
}

/** True only when the HTTP request genuinely originates from localhost / loopback. */
function isLoopbackRequest(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (forwarded) return false;
  const remote = (req.socket && req.socket.remoteAddress) || '';
  return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
}

/** Sign an admin session token valid for 30 days. */
function issueAdminToken(label = 'Admin') {
  const payload = Buffer.from(JSON.stringify({
    role: 'admin',
    label,
    iat: Date.now(),
    exp: Date.now() + 30 * 24 * 60 * 60 * 1000
  })).toString('base64url');

  const sig = crypto.createHmac('sha256', getAdminKey()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}

/** Verify a signed admin token or raw admin key. */
function verifyAdminToken(token) {
  if (!token || typeof token !== 'string') return null;
  const trimmed = token.trim();

  const adminKey = getAdminKey();
  if (trimmed.length === adminKey.length) {
    try {
      if (crypto.timingSafeEqual(Buffer.from(trimmed), Buffer.from(adminKey))) {
        return { role: 'admin', label: 'Key Admin' };
      }
    } catch (_) {}
  }

  const parts = trimmed.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;

  const expectedSig = crypto.createHmac('sha256', adminKey).update(payload).digest('base64url');
  if (sig.length !== expectedSig.length) return null;

  try {
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!decoded || decoded.role !== 'admin') return null;
    if (decoded.exp && Date.now() > decoded.exp) return null;
    return decoded;
  } catch (_) {
    return null;
  }
}

/** Extract admin token from request headers. */
function getAdminFromRequest(req) {
  const directKey = req.headers['x-admin-key'] || '';
  if (directKey) {
    const ok = verifyAdminToken(String(directKey));
    if (ok) return ok;
  }
  const adminHeader = req.headers['x-admin-token'] || '';
  if (adminHeader) {
    const ok = verifyAdminToken(String(adminHeader));
    if (ok) return ok;
  }
  const auth = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
  if (auth) {
    const ok = verifyAdminToken(auth);
    if (ok) return ok;
  }
  return null;
}

module.exports = {
  getAdminKey,
  getAdminEmail,
  isAdminEmail,
  isLoopbackRequest,
  issueAdminToken,
  verifyAdminToken,
  getAdminFromRequest
};
