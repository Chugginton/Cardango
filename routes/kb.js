/**
 * routes/kb.js
 * Fast RAG Knowledge Base endpoints powered by Supabase pgvector + Gemini API Free Tier.
 *   GET  /api/kb/status
 *   POST /api/kb/ask
 *   POST /api/admin/kb/sync    (Admin only)
 *   POST /api/admin/kb/ingest  (Admin only)
 */

const crypto = require('crypto');
const { readBody, json } = require('../lib/middleware');
const { getAdminFromRequest } = require('../lib/admin');
const {
  getKnowledgeBaseStatus,
  syncKnowledgeBase,
  upsertDocument,
  askKnowledgeBase
} = require('../lib/rag');

async function handle(req, res, pathname) {
  if (req.method === 'GET' && pathname === '/api/kb/status') {
    const status = await getKnowledgeBaseStatus();
    json(res, 200, { success: true, ...status });
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/kb/ask') {
    try {
      const body = JSON.parse(await readBody(req) || '{}');
      const result = await askKnowledgeBase(body.question);
      res.setHeader('X-Cache', result.cacheHit ? 'HIT' : 'MISS');
      json(res, 200, {
        success: true,
        answer: result.answer,
        citations: result.citations,
        model: result.model
      });
    } catch (err) {
      const code = err.message.includes('enter a question') || err.message.includes('500 characters') ? 400 : 500;
      json(res, code, { error: err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/admin/kb/sync') {
    const admin = getAdminFromRequest(req);
    if (!admin) {
      json(res, 403, { error: 'Admin authorization required.' });
      return true;
    }
    try {
      const summary = await syncKnowledgeBase({ includeBuiltInDocs: true, includeCards: true });
      json(res, 200, summary);
    } catch (err) {
      json(res, 500, { error: 'Knowledge Base sync failed: ' + err.message });
    }
    return true;
  }

  if (req.method === 'POST' && pathname === '/api/admin/kb/ingest') {
    const admin = getAdminFromRequest(req);
    if (!admin) {
      json(res, 403, { error: 'Admin authorization required.' });
      return true;
    }
    try {
      const body = JSON.parse(await readBody(req) || '{}');
      const title = String(body.title || '').trim();
      const content = String(body.content || '').trim();
      if (!title || !content) {
        json(res, 400, { error: 'Title and document content are required.' });
        return true;
      }
      const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
      const docId = String(body.id || `doc-${slug}-${crypto.createHash('md5').update(title).digest('hex').slice(0, 6)}`);
      const result = await upsertDocument({
        id: docId,
        source_type: String(body.source_type || 'guide').trim(),
        title,
        url: String(body.url || 'marketplace.html').trim(),
        content
      });
      json(res, 200, { success: true, document: result });
    } catch (err) {
      json(res, 500, { error: 'Document ingest failed: ' + err.message });
    }
    return true;
  }

  return false;
}

module.exports = { handle };
