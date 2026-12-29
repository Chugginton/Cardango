/**
 * lib/middleware.js
 * Shared HTTP helpers: CORS headers, JSON body parser, gzip + ETag responders.
 */

const crypto = require('crypto');
const zlib = require('zlib');

/** Apply CORS headers to every response. */
function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Admin-Token, X-Admin-Key');
}

/** Read the full request body as a string, then resolve. */
function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => resolve(body));
    req.on('error', reject);
  });
}

/** Extract Bearer token from Authorization header. */
function getBearerToken(req) {
  return (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '').trim();
}

/** Compute a lightweight weak/strong ETag from a Buffer or string. */
function computeETag(buf) {
  const hash = crypto.createHash('sha1').update(buf).digest('base64url');
  return `"${hash}"`;
}

/**
 * Send a buffer with optional gzip compression, ETag revalidation (304), and Cache-Control.
 */
function sendOptimized(req, res, statusCode, rawBuffer, { contentType = 'application/octet-stream', cacheControl = null, etag = null, gzipBuffer = null } = {}) {
  const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(String(rawBuffer || ''), 'utf8');
  const resolvedEtag = etag || computeETag(buf);

  const headers = {
    'Content-Type': contentType,
    'ETag': resolvedEtag,
    'Vary': 'Accept-Encoding'
  };
  if (cacheControl) headers['Cache-Control'] = cacheControl;

  const ifNoneMatch = req && req.headers && req.headers['if-none-match'];
  if (ifNoneMatch && ifNoneMatch.split(',').map(s => s.trim()).includes(resolvedEtag)) {
    res.writeHead(304, headers);
    res.end();
    return;
  }

  const acceptEncoding = (req && req.headers && req.headers['accept-encoding']) || '';
  const isTextOrSvg = /(json|javascript|text\/|svg\+xml)/i.test(contentType);
  if (isTextOrSvg && acceptEncoding.includes('gzip') && buf.length >= 512) {
    const gz = gzipBuffer || zlib.gzipSync(buf, { level: 6 });
    headers['Content-Encoding'] = 'gzip';
    headers['Content-Length'] = gz.length;
    res.writeHead(statusCode, headers);
    res.end(gz);
    return;
  }

  headers['Content-Length'] = buf.length;
  res.writeHead(statusCode, headers);
  res.end(buf);
}

/** Send a JSON response (supports optional gzip, ETag, and Cache-Control when req is passed). */
function json(res, statusCode, payload, { req = null, cacheControl = null } = {}) {
  const serialized = JSON.stringify(payload);
  if (req) {
    sendOptimized(req, res, statusCode, serialized, {
      contentType: 'application/json; charset=utf-8',
      cacheControl
    });
    return;
  }
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(serialized);
}

module.exports = { setCors, readBody, getBearerToken, computeETag, sendOptimized, json };
