/**
 * routes/cards.js
 * Pure PostgreSQL (Supabase) card catalog, upload submission, and deletion request routes.
 * Sends instant Admin email notifications when a user submits an upload or deletion request.
 */

const supabase = require('../lib/supabase');
const { uploadBase64ToSupabase, downloadAndUploadUrlToSupabase } = require('../lib/storage');
const { readBody, json } = require('../lib/middleware');
const { getAdminFromRequest } = require('../lib/admin');
const { sendAdminNotification } = require('../lib/mailer');
const ModerationStore = require('../lib/moderation');
const { deletePublishedCard } = require('../lib/card_publisher');
const { cardsCache } = require('../lib/cache');

const VALID_CATEGORIES = [
  'dev', 'pokemon', 'anime', 'cricket', 'football', 'supercars',
  'bikes', 'f1', 'tcg', 'marvel', 'gaming', 'vintage',
  'pack-10', 'pack-20', 'booster-box', 'mystery-box', 'starter-deck',
  'graded', 'limited', 'hentai'
];
const MAX_PAYLOAD_SIZE = 10 * 1024 * 1024; // 10 MB

// In-flight + short-window deduplication so concurrent duplicate POST bursts collapse to 1 insert & 1 email
const inFlightUploads = new Map();
const recentUploadResults = new Map();
const RECENT_UPLOAD_TTL_MS = 30 * 1000;

function pruneRecentUploads() {
  const now = Date.now();
  for (const [k, entry] of recentUploadResults.entries()) {
    if (now - entry.ts > RECENT_UPLOAD_TTL_MS) recentUploadResults.delete(k);
  }
}

function getBaseUrl(req) {
  const protocol = req.headers['x-forwarded-proto'] || 'http';
  const host = req.headers['host'] || `localhost:${process.env.PORT || 3000}`;
  return `${protocol}://${host}`;
}

async function handle(req, res, pathname, reqUrl) {
  // ── GET /api/cards (Cached Supabase PostgreSQL + Optional Pagination) ──────
  if (req.method === 'GET' && pathname === '/api/cards') {
    const category   = (reqUrl.searchParams.get('category') || 'all').toLowerCase().trim();
    const search     = (reqUrl.searchParams.get('search') || '').trim();
    const inCarousel = reqUrl.searchParams.get('carousel') === 'true';

    const rawLimit  = reqUrl.searchParams.get('limit');
    const rawPage   = reqUrl.searchParams.get('page');
    const rawOffset = reqUrl.searchParams.get('offset');
    const isPaginated = rawLimit !== null || rawPage !== null;
    const limit  = isPaginated ? Math.min(Math.max(parseInt(rawLimit || '24', 10) || 24, 1), 200) : null;
    const page   = rawPage !== null ? Math.max(parseInt(rawPage, 10) || 1, 1) : 1;
    const offset = isPaginated
      ? (rawOffset !== null ? Math.max(parseInt(rawOffset, 10) || 0, 0) : (page - 1) * limit)
      : 0;

    const cacheKey = `${category}|${search.toLowerCase()}|${inCarousel}|${limit || 'all'}|${offset}`;

    try {
      const { value: rows, cacheHit } = await cardsCache.getOrLoad(cacheKey, async () => {
        let query = supabase.from('cards').select('*').order('id', { ascending: true });
        if (category && category !== 'all') {
          if (category === 'sports') {
            query = query.in('category', ['cricket', 'football', 'f1']);
          } else if (category === 'packs') {
            query = query.in('category', ['pack-10', 'pack-20', 'booster-box', 'mystery-box', 'starter-deck']);
          } else if (category === 'vehicles') {
            query = query.in('category', ['supercars', 'bikes', 'f1']);
          } else {
            query = query.eq('category', category);
          }
        }
        if (inCarousel) query = query.eq('is_in_carousel', true);
        if (search)     query = query.ilike('title', `%${search}%`);
        if (isPaginated) {
          query = query.range(offset, offset + limit - 1);
        }

        const { data, error } = await query;
        if (error) throw error;
        return data || [];
      });

      res.setHeader('X-Cache', cacheHit ? 'HIT' : 'MISS');
      if (isPaginated) {
        res.setHeader('X-Page-Limit', String(limit));
        res.setHeader('X-Page-Offset', String(offset));
      }
      json(res, 200, rows, {
        req,
        cacheControl: 'public, max-age=15, stale-while-revalidate=30'
      });
    } catch (err) {
      json(res, 500, { error: 'Supabase PostgreSQL error: ' + err.message });
    }
    return true;
  }

  // ── GET /api/cards/pending (public summary of pending moderation items) ───
  if (req.method === 'GET' && pathname === '/api/cards/pending') {
    try {
      const all = await ModerationStore.listRequests(supabase, { status: 'pending' });
      const pending = all.map(r => ({
        id: r.id,
        request_type: r.request_type,
        status: r.status,
        card_id: r.card_id,
        card_title: r.card_title,
        category: r.category,
        requested_by_name: r.requested_by_name,
        created_at: r.created_at
      }));
      json(res, 200, { success: true, pending });
    } catch (err) {
      json(res, 500, { error: err.message });
    }
    return true;
  }

  // ── POST /api/upload-image (base64 -> Supabase Storage) ───────────────────
  if (req.method === 'POST' && pathname === '/api/upload-image') {
    try {
      const payload  = JSON.parse(await readBody(req));
      const imageUrl = await uploadBase64ToSupabase(payload.data || payload.image);
      if (!imageUrl) { json(res, 400, { error: 'Invalid or missing image data' }); return true; }
      json(res, 200, { success: true, url: imageUrl });
    } catch (err) {
      json(res, 500, { error: 'Failed to process image: ' + err.message });
    }
    return true;
  }

  // ── POST /api/upload-image-url (remote URL -> Supabase Storage) ───────────
  if (req.method === 'POST' && pathname === '/api/upload-image-url') {
    try {
      const payload = JSON.parse(await readBody(req));
      if (!payload.url) { json(res, 400, { error: 'Missing image URL' }); return true; }
      const savedUrl = await downloadAndUploadUrlToSupabase(payload.url);
      json(res, 200, { success: true, url: savedUrl });
    } catch (err) {
      json(res, 500, { error: 'Failed to download image: ' + err.message });
    }
    return true;
  }

  // ── POST /api/cards (Submit card to Supabase moderation_requests queue) ────
  if (req.method === 'POST' && pathname === '/api/cards') {
    let body = '';
    await new Promise((resolve, reject) => {
      req.on('data', chunk => {
        body += chunk;
        if (body.length > MAX_PAYLOAD_SIZE) {
          json(res, 413, { error: 'Payload too large (Max 10MB)' });
          req.destroy();
          resolve();
        }
      });
      req.on('end', resolve);
      req.on('error', reject);
    });

    if (res.headersSent) return true;

    try {
      let cardData;
      try {
        cardData = JSON.parse(body);
      } catch (_) {
        json(res, 400, { error: 'Malformed JSON payload' }); return true;
      }

      const rawCategory = (cardData.category || '').toLowerCase().trim();
      if (!cardData.title || !rawCategory || cardData.price_usd == null || !cardData.image_url) {
        json(res, 400, { error: 'Missing required fields: title, category, price_usd, image_url' }); return true;
      }
      if (!VALID_CATEGORIES.includes(rawCategory)) {
        json(res, 400, { error: `Invalid category. Must be one of: ${VALID_CATEGORIES.join(', ')}` }); return true;
      }

      const priceInr = Number(cardData.price_usd);
      if (Number.isNaN(priceInr) || priceInr < 0) {
        json(res, 400, { error: 'Price (INR) must be a valid positive number' }); return true;
      }

      const calculatedEth = cardData.price_eth
        ? Number(cardData.price_eth)
        : Number((priceInr / (83 * 2800)).toFixed(6));

      const supabaseBase = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
      const alreadyInOwnStorage = supabaseBase && String(cardData.image_url).startsWith(`${supabaseBase}/storage/`);

      const uploadKey = `${(cardData.owner_email || 'collector@cardango.com').trim().toLowerCase()}::${rawCategory}::${String(cardData.title).trim().toLowerCase()}`;
      const clientReqKey = cardData.client_request_id ? `req::${String(cardData.client_request_id).trim()}` : '';

      pruneRecentUploads();
      const cachedRecent = (clientReqKey && recentUploadResults.get(clientReqKey)) || recentUploadResults.get(uploadKey);
      if (cachedRecent) {
        json(res, 200, {
          success: true,
          pendingApproval: true,
          duplicatePrevented: true,
          request: cachedRecent.request,
          message: 'Card already submitted and waiting for Admin approval.'
        });
        return true;
      }

      const activePromise = (clientReqKey && inFlightUploads.get(clientReqKey)) || inFlightUploads.get(uploadKey);
      if (activePromise) {
        const sharedResult = await activePromise;
        json(res, 200, {
          success: true,
          pendingApproval: true,
          duplicatePrevented: true,
          request: sharedResult.request,
          message: 'Concurrent duplicate upload collapsed safely.'
        });
        return true;
      }

      const processUploadPromise = (async () => {
        let finalImageUrl = cardData.image_url;
        try {
          if (finalImageUrl.startsWith('data:image/')) {
            const saved = await uploadBase64ToSupabase(finalImageUrl);
            if (saved) finalImageUrl = saved;
          } else if ((finalImageUrl.startsWith('http://') || finalImageUrl.startsWith('https://')) && !alreadyInOwnStorage) {
            const cached = await downloadAndUploadUrlToSupabase(finalImageUrl);
            if (cached) finalImageUrl = cached;
          }
        } catch (imgErr) {
          console.warn('Image storage error, using raw URL:', imgErr.message);
        }

        const pendingPayload = {
          title: String(cardData.title).trim(),
          category: rawCategory,
          price_usd: priceInr,
          price_eth: Number.isNaN(calculatedEth) ? 0 : calculatedEth,
          image_url: finalImageUrl,
          is_in_carousel: cardData.is_in_carousel === true || cardData.is_in_carousel === 'true',
          is_spotlight: cardData.is_spotlight === true || cardData.is_spotlight === 'true' || cardData.ascii_cover === true || cardData.ascii_cover === 'true',
          description: String(cardData.description || 'Authentic collectible slab.').trim(),
          is_in_trade: cardData.is_in_trade === true || cardData.is_in_trade === 'true',
          owner_id: cardData.owner_id || 'usr_collector',
          owner_name: (cardData.owner_name || 'Verified Collector').trim(),
          owner_email: (cardData.owner_email || 'collector@cardango.com').trim(),
          owner_role: (cardData.owner_role || 'Vault Verified • Uploader').trim()
        };

        const existingPending = await ModerationStore.findPendingUploadDuplicate({
          supabase,
          card_title: pendingPayload.title,
          category: pendingPayload.category,
          requested_by_email: pendingPayload.owner_email
        });
        if (existingPending) {
          return { request: existingPending, duplicatePrevented: true };
        }

        const request = await ModerationStore.createRequest({
          supabase,
          request_type: 'upload',
          card_title: pendingPayload.title,
          category: pendingPayload.category,
          payload: pendingPayload,
          requested_by_name: pendingPayload.owner_name,
          requested_by_email: pendingPayload.owner_email
        });

        const baseUrl = getBaseUrl(req);
        sendAdminNotification({
          subject: `📥 New Card Upload Waiting Approval: ${pendingPayload.title}`,
          heading: 'New Card Submitted for Approval',
          bodyHtml: `
            <p><strong>${pendingPayload.owner_name}</strong> (${pendingPayload.owner_email}) submitted a card into <strong>${pendingPayload.category.toUpperCase()}</strong>.</p>
            <p><strong>Card:</strong> ${pendingPayload.title}<br><strong>Price:</strong> ₹${priceInr.toLocaleString('en-IN')}<br><strong>Request ID:</strong> <code>${request.id}</code></p>
          `,
          actionUrl: `${baseUrl}/admin.html`,
          actionLabel: 'Review & Accept in Admin Console'
        });

        return { request, duplicatePrevented: false };
      })();

      inFlightUploads.set(uploadKey, processUploadPromise);
      if (clientReqKey) inFlightUploads.set(clientReqKey, processUploadPromise);

      let result;
      try {
        result = await processUploadPromise;
        const cached = { ts: Date.now(), request: result.request };
        recentUploadResults.set(uploadKey, cached);
        if (clientReqKey) recentUploadResults.set(clientReqKey, cached);
      } finally {
        inFlightUploads.delete(uploadKey);
        if (clientReqKey) inFlightUploads.delete(clientReqKey);
      }

      json(res, result.duplicatePrevented ? 200 : 202, {
        success: true,
        pendingApproval: true,
        duplicatePrevented: result.duplicatePrevented,
        request: result.request,
        message: result.duplicatePrevented
          ? 'Card is already in the Supabase moderation queue waiting for Admin approval.'
          : 'Card submitted to Supabase moderation queue. It will go live once the Admin accepts it.'
      });
    } catch (err) {
      console.error('POST /api/cards error:', err);
      if (!res.headersSent) json(res, 500, { error: 'Failed to submit card: ' + err.message });
    }
    return true;
  }

  // ── POST /api/cards/:id/request-delete ────────────────────────────────────
  const reqDelMatch = pathname.match(/^\/api\/cards\/([^/]+)\/request-delete$/);
  if (req.method === 'POST' && reqDelMatch) {
    const cardId = decodeURIComponent(reqDelMatch[1]).trim();
    try {
      const body = JSON.parse(await readBody(req) || '{}');
      const request = await ModerationStore.createRequest({
        supabase,
        request_type: 'deletion',
        card_id: /^\d+$/.test(cardId) ? Number(cardId) : null,
        card_title: body.title || `Card #${cardId}`,
        category: body.category || '',
        reason: body.reason || 'Collector requested removal',
        requested_by_name: body.requested_by_name || 'Collector',
        requested_by_email: body.requested_by_email || ''
      });

      const baseUrl = getBaseUrl(req);
      sendAdminNotification({
        subject: `🗑️ Card Deletion Requested: ${request.card_title}`,
        heading: 'Card Deletion Request Waiting Approval',
        bodyHtml: `
          <p><strong>${request.requested_by_name}</strong> requested deleting <strong>${request.card_title}</strong>.</p>
          <p><strong>Reason:</strong> ${request.reason}<br><strong>Request ID:</strong> <code>${request.id}</code></p>
        `,
        actionUrl: `${baseUrl}/admin.html`,
        actionLabel: 'Accept or Reject Deletion'
      });

      json(res, 202, {
        success: true,
        pendingDeletion: true,
        request,
        message: 'Deletion request saved to Supabase. Only Admin can approve removal.'
      });
    } catch (err) {
      json(res, 500, { error: err.message });
    }
    return true;
  }

  // ── DELETE /api/cards/:id (ADMIN ONLY) ────────────────────────────────────
  if (req.method === 'DELETE' && pathname.startsWith('/api/cards/')) {
    const admin = getAdminFromRequest(req);
    if (!admin) {
      json(res, 403, { error: 'Only Admin can delete cards. Please submit a deletion request for Admin approval.' });
      return true;
    }

    const cardId = pathname.replace('/api/cards/', '').trim();
    if (!cardId) return false;
    try {
      const result = await deletePublishedCard({ cardId });
      json(res, 200, { success: true, deletedId: cardId, ...result });
    } catch (err) {
      json(res, 500, { error: err.message });
    }
    return true;
  }

  // ── POST /api/cards/delete-by-title (ADMIN ONLY) ──────────────────────────
  if (req.method === 'POST' && pathname === '/api/cards/delete-by-title') {
    const admin = getAdminFromRequest(req);
    if (!admin) {
      json(res, 403, { error: 'Only Admin can delete cards. Please submit a deletion request for Admin approval.' });
      return true;
    }

    try {
      const { title } = JSON.parse(await readBody(req) || '{}');
      if (!title) { json(res, 400, { error: 'Title required' }); return true; }
      const result = await deletePublishedCard({ title: title.trim() });
      json(res, 200, { success: true, title: title.trim(), ...result });
    } catch (err) {
      json(res, 500, { error: err.message });
    }
    return true;
  }

  return false;
}

module.exports = { handle };
