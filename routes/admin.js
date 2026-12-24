/**
 * routes/admin.js
 * Admin authentication, moderation queue, live trade monitor & PostgreSQL diagnostics.
 * Works both locally (1-click laptop claim / email login / key) and on Render (email login / key).
 */

const supabase = require('../lib/supabase');
const { readBody, json } = require('../lib/middleware');
const { isLoopbackRequest, issueAdminToken, verifyAdminToken, getAdminFromRequest, getAdminEmail } = require('../lib/admin');
const ModerationStore = require('../lib/moderation');
const TradesService = require('../trades_service');
const { publishApprovedCard, deletePublishedCard } = require('../lib/card_publisher');

async function getSupabaseDiagnostics() {
  const result = { connected: false, engine: 'PostgreSQL (Supabase)', tables: {} };
  const requiredTables = [
    'cards',
    'trades',
    'trade_listings',
    'moderation_requests',
    'collector_accounts',
    'collector_sessions',
    'collector_items'
  ];
  for (const table of requiredTables) {
    try {
      const { error } = await supabase.from(table).select('*', { head: true, count: 'exact' });
      result.tables[table] = error ? { ok: false, error: error.message } : { ok: true };
      if (!error) result.connected = true;
    } catch (err) {
      result.tables[table] = { ok: false, error: err.message };
    }
  }
  return result;
}

async function handle(req, res, pathname) {
  const PORT = process.env.PORT || 3000;

  // ── GET /api/admin/status ─────────────────────────────────────────────────
  if (req.method === 'GET' && pathname === '/api/admin/status') {
    const admin = getAdminFromRequest(req);
    const canClaimLocalLaptop = isLoopbackRequest(req);
    const response = {
      isAdmin: Boolean(admin),
      adminLabel: admin ? admin.label : null,
      adminEmail: getAdminEmail() || null,
      canClaimLocalLaptop
    };
    if (admin) {
      response.supabase = await getSupabaseDiagnostics();
    }
    json(res, 200, response);
    return true;
  }

  // ── POST /api/admin/claim-laptop (localhost loopback only) ────────────────
  if (req.method === 'POST' && pathname === '/api/admin/claim-laptop') {
    if (!isLoopbackRequest(req)) {
      json(res, 403, { error: 'Laptop auto-claim is only allowed locally. Sign in with your Admin email or Admin Key.' });
      return true;
    }
    const token = issueAdminToken('This Laptop (Admin)');
    json(res, 200, { success: true, token, adminLabel: 'This Laptop (Admin)' });
    return true;
  }

  // ── POST /api/admin/login ─────────────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/api/admin/login') {
    try {
      const payload = JSON.parse(await readBody(req) || '{}');
      const key = (payload.adminKey || '').trim();
      const verified = verifyAdminToken(key);
      if (!verified) {
        json(res, 401, { error: 'Invalid Admin Key' });
        return true;
      }
      const token = issueAdminToken('Verified Admin');
      json(res, 200, { success: true, token, adminLabel: 'Verified Admin' });
    } catch (err) {
      json(res, 400, { error: 'Invalid JSON payload' });
    }
    return true;
  }

  if (!pathname.startsWith('/api/admin/')) return false;

  const admin = getAdminFromRequest(req);
  if (!admin) {
    json(res, 403, { error: 'Admin authorization required. Sign in as Admin to access this endpoint.' });
    return true;
  }

  // ── GET /api/admin/queue (Pending Uploads, Pending Deletions, History & Live Trades)
  if (req.method === 'GET' && pathname === '/api/admin/queue') {
    try {
      const all = await ModerationStore.listRequests(supabase);
      const pendingUploads = all.filter(r => r.request_type === 'upload' && r.status === 'pending');
      const pendingDeletions = all.filter(r => r.request_type === 'deletion' && r.status === 'pending');
      const history = all.filter(r => r.status !== 'pending').slice(0, 30);

      let recentTrades = [];
      try {
        recentTrades = await TradesService.listTrades({ supabase });
      } catch (_) {}

      json(res, 200, {
        success: true,
        pendingUploads,
        pendingDeletions,
        history,
        recentTrades: recentTrades.slice(0, 25)
      });
    } catch (err) {
      json(res, 500, { error: err.message });
    }
    return true;
  }

  // ── POST /api/admin/uploads/deduplicate (Remove duplicate pending uploads) ──
  if (req.method === 'POST' && pathname === '/api/admin/uploads/deduplicate') {
    try {
      const pendingUploads = await ModerationStore.listRequests(supabase, { status: 'pending', limit: 1000 });
      const uploadRows = pendingUploads.filter(r => r.request_type === 'upload');
      const seenKeys = new Set();
      const duplicateIds = [];

      for (const row of uploadRows) {
        const key = `${String(row.card_title || '').trim().toLowerCase()}::${String(row.category || '').trim().toLowerCase()}::${String(row.requested_by_email || '').trim().toLowerCase()}`;
        if (seenKeys.has(key)) {
          duplicateIds.push(row.id);
        } else {
          seenKeys.add(key);
        }
      }

      const removedCount = duplicateIds.length > 0
        ? await ModerationStore.deleteRequestsByIds(duplicateIds, supabase)
        : 0;

      json(res, 200, {
        success: true,
        removedCount,
        remainingUniqueCount: seenKeys.size
      });
    } catch (err) {
      json(res, 500, { error: 'Failed to deduplicate pending uploads: ' + err.message });
    }
    return true;
  }

  // ── POST /api/admin/uploads/:id/approve ───────────────────────────────────
  const uploadApproveMatch = pathname.match(/^\/api\/admin\/uploads\/([^/]+)\/approve$/);
  if (req.method === 'POST' && uploadApproveMatch) {
    const reqId = decodeURIComponent(uploadApproveMatch[1]);
    try {
      const item = await ModerationStore.getRequestById(reqId, supabase);
      if (!item || item.request_type !== 'upload') {
        json(res, 404, { error: 'Upload request not found' }); return true;
      }
      if (item.status === 'approved') {
        json(res, 200, { success: true, alreadyApproved: true, request: item }); return true;
      }

      const published = await publishApprovedCard(item, req, PORT);
      const updated = await ModerationStore.updateStatus(reqId, 'approved', admin.label, supabase);
      json(res, 200, {
        success: true,
        request: updated,
        card: published.card,
        savedInSupabase: true
      });
    } catch (err) {
      json(res, 500, { error: 'Failed to approve upload: ' + err.message });
    }
    return true;
  }

  // ── POST /api/admin/uploads/:id/reject ────────────────────────────────────
  const uploadRejectMatch = pathname.match(/^\/api\/admin\/uploads\/([^/]+)\/reject$/);
  if (req.method === 'POST' && uploadRejectMatch) {
    const reqId = decodeURIComponent(uploadRejectMatch[1]);
    try {
      const item = await ModerationStore.getRequestById(reqId, supabase);
      if (!item || item.request_type !== 'upload') {
        json(res, 404, { error: 'Upload request not found' }); return true;
      }
      const updated = await ModerationStore.updateStatus(reqId, 'rejected', admin.label, supabase);
      json(res, 200, { success: true, request: updated });
    } catch (err) {
      json(res, 500, { error: err.message });
    }
    return true;
  }

  // ── POST /api/admin/deletions/:id/approve ─────────────────────────────────
  const delApproveMatch = pathname.match(/^\/api\/admin\/deletions\/([^/]+)\/approve$/);
  if (req.method === 'POST' && delApproveMatch) {
    const reqId = decodeURIComponent(delApproveMatch[1]);
    try {
      const item = await ModerationStore.getRequestById(reqId, supabase);
      if (!item || item.request_type !== 'deletion') {
        json(res, 404, { error: 'Deletion request not found' }); return true;
      }
      if (item.status === 'approved') {
        json(res, 200, { success: true, alreadyApproved: true, request: item }); return true;
      }

      const deletionResult = await deletePublishedCard({
        cardId: item.card_id,
        title: item.card_title
      });
      const updated = await ModerationStore.updateStatus(reqId, 'approved', admin.label, supabase);
      json(res, 200, {
        success: true,
        request: updated,
        deletedId: item.card_id,
        deletedTitle: item.card_title,
        ...deletionResult
      });
    } catch (err) {
      json(res, 500, { error: 'Failed to approve deletion: ' + err.message });
    }
    return true;
  }

  // ── POST /api/admin/deletions/:id/reject ──────────────────────────────────
  const delRejectMatch = pathname.match(/^\/api\/admin\/deletions\/([^/]+)\/reject$/);
  if (req.method === 'POST' && delRejectMatch) {
    const reqId = decodeURIComponent(delRejectMatch[1]);
    try {
      const item = await ModerationStore.getRequestById(reqId, supabase);
      if (!item || item.request_type !== 'deletion') {
        json(res, 404, { error: 'Deletion request not found' }); return true;
      }
      const updated = await ModerationStore.updateStatus(reqId, 'rejected', admin.label, supabase);
      json(res, 200, { success: true, request: updated });
    } catch (err) {
      json(res, 500, { error: err.message });
    }
    return true;
  }

  return false;
}

module.exports = { handle };
