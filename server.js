/**
 * CARDANGO Backend — Entry Point
 *
 * Thin dispatcher that delegates to route modules:
 *   routes/auth.js   → /api/health, /api/auth/*, /api/user/sync
 *   routes/cards.js  → /api/cards, /api/upload-image, /api/upload-image-url
 *   routes/trades.js → /api/trades/*
 *   routes/export.js → /api/export-sql
 *
 * Static files are served from the project root directory.
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const http = require('http');
const fs   = require('fs');
const zlib = require('zlib');

const { setCors, computeETag, sendOptimized } = require('./lib/middleware');

const PUBLIC_DIR = path.resolve(__dirname, 'public');
const staticFileCache = new Map();

function getCacheControlForAsset(relPath, ext) {
  if (ext === '.html') return 'no-cache';
  if (relPath.startsWith('uploads/') || ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.svg'].includes(ext)) {
    return 'public, max-age=3600, stale-while-revalidate=86400';
  }
  if (['.css', '.js'].includes(ext)) {
    return 'public, max-age=300, stale-while-revalidate=600';
  }
  return 'public, max-age=60';
}

// Route modules
const authRoutes   = require('./routes/auth');
const adminRoutes  = require('./routes/admin');
const cardsRoutes  = require('./routes/cards');
const tradesRoutes = require('./routes/trades');
const kbRoutes     = require('./routes/kb');
const exportRoutes = require('./routes/export');

// ── MIME types for static file serving ──────────────────────────────────────
const MIME_TYPES = {
  '.html': 'text/html',
  '.css':  'text/css',
  '.js':   'application/javascript',
  '.json': 'application/json',
  '.png':  'image/png',
  '.jpg':  'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif':  'image/gif',
  '.svg':  'image/svg+xml',
  '.sql':  'text/plain'
};

const PORT = process.env.PORT || 3000;

// ── HTTP server ──────────────────────────────────────────────────────────────
const server = http.createServer(async (req, res) => {
  const reqUrl   = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const pathname = reqUrl.pathname;

  // CORS preflight
  setCors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // ── API routing ────────────────────────────────────────────────────────────
  try {
    if (await authRoutes.handle(req, res, pathname))             return;
    if (await adminRoutes.handle(req, res, pathname))            return;
    if (await cardsRoutes.handle(req, res, pathname, reqUrl))    return;
    if (await tradesRoutes.handle(req, res, pathname, reqUrl))   return;
    if (await kbRoutes.handle(req, res, pathname))               return;
    if (await exportRoutes.handle(req, res, pathname))           return;
  } catch (err) {
    console.error('Unhandled route error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Internal server error' }));
    }
    return;
  }

  // ── Static file serving (In-memory cache + pre-compressed gzip + ETag) ─────
  const rawPath = decodeURIComponent(pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, ''));
  let filePath = path.resolve(PUBLIC_DIR, rawPath);

  // Prevent path traversal outside PUBLIC_DIR and block hidden dotfiles
  const isHiddenSegment = rawPath.split('/').some(seg => seg.startsWith('.') && seg !== '.well-known');
  if ((filePath !== PUBLIC_DIR && !filePath.startsWith(PUBLIC_DIR + path.sep)) || isHiddenSegment) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  let stat = null;
  try {
    stat = fs.statSync(filePath);
    if (stat.isDirectory()) {
      filePath = path.join(filePath, 'index.html');
      stat = fs.statSync(filePath);
    }
  } catch (_) {
    stat = null;
  }

  // Fallback to index.html only for clean extensionless routes (never for missing .js/.css/.png assets)
  if (!stat) {
    const requestedExt = path.extname(rawPath).toLowerCase();
    if (pathname.startsWith('/.well-known/') || pathname === '/favicon.ico' || requestedExt) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
    filePath = path.join(PUBLIC_DIR, 'index.html');
    try {
      stat = fs.statSync(filePath);
    } catch (_) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('File not found');
      return;
    }
  }

  const ext = path.extname(filePath).toLowerCase();
  const contentType = (MIME_TYPES[ext] || 'application/octet-stream') + (['.html', '.css', '.js', '.json', '.sql', '.svg'].includes(ext) ? '; charset=utf-8' : '');
  const relPath = path.relative(PUBLIC_DIR, filePath).replace(/\\/g, '/');
  const cacheControl = getCacheControlForAsset(relPath, ext);

  let cached = staticFileCache.get(filePath);
  if (!cached || cached.mtimeMs !== stat.mtimeMs) {
    try {
      const raw = fs.readFileSync(filePath);
      const compressible = raw.length >= 512 && ['.html', '.css', '.js', '.json', '.svg', '.sql'].includes(ext);
      cached = {
        mtimeMs: stat.mtimeMs,
        raw,
        gzipped: compressible ? zlib.gzipSync(raw, { level: 6 }) : null,
        etag: computeETag(raw)
      };
      staticFileCache.set(filePath, cached);
    } catch (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('File not found');
      return;
    }
  }

  sendOptimized(req, res, 200, cached.raw, {
    contentType,
    cacheControl,
    etag: cached.etag,
    gzipBuffer: cached.gzipped
  });
});

server.listen(PORT, () => {
  console.log(`  CARDANGO Server running on port ${PORT}`);
  console.log(`  Local URL:   http://localhost:${PORT}`);
});

process.on('uncaughtException',   err => console.error('Uncaught Exception:', err.message));
process.on('unhandledRejection',  reason => console.error('Unhandled Rejection:', reason));
