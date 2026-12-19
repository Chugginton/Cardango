/**
 * lib/moderation.js
 * Persistent queue for card upload approvals & card deletion requests.
 * Stores locally in moderation_queue.json and mirrors to Supabase `moderation_requests` if available.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const QUEUE_FILE = path.join(__dirname, '..', 'moderation_queue.json');
const APPROVED_FALLBACK_FILE = path.join(__dirname, '..', 'approved_cards_fallback.json');

function readJsonFile(filePath, fallback) {
  try {
    if (fs.existsSync(filePath)) {
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw || 'null');
      return parsed !== null ? parsed : fallback;
    }
  } catch (err) {
    console.warn(`[Moderation] Failed reading ${path.basename(filePath)}:`, err.message);
  }
  return fallback;
}

function writeJsonFile(filePath, data) {
  try {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
  } catch (err) {
    console.warn(`[Moderation] Failed writing ${path.basename(filePath)}:`, err.message);
  }
}

function generateId(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

const ModerationStore = {
  readQueue() {
    const q = readJsonFile(QUEUE_FILE, []);
    return Array.isArray(q) ? q : [];
  },

  writeQueue(items) {
    writeJsonFile(QUEUE_FILE, items);
  },

  readFallbackCards() {
    const c = readJsonFile(APPROVED_FALLBACK_FILE, []);
    return Array.isArray(c) ? c : [];
  },

  addFallbackCard(card) {
    const list = this.readFallbackCards();
    const withId = { ...card, id: card.id || Date.now() };
    list.unshift(withId);
    writeJsonFile(APPROVED_FALLBACK_FILE, list);
    return withId;
  },

  removeFallbackCard(cardId, title) {
    const list = this.readFallbackCards();
    const cleanTitle = (title || '').toLowerCase().trim();
    const next = list.filter(c => {
      if (cardId != null && String(c.id) === String(cardId)) return false;
      if (cleanTitle && (c.title || '').toLowerCase().trim() === cleanTitle) return false;
      return true;
    });
    if (next.length !== list.length) {
      writeJsonFile(APPROVED_FALLBACK_FILE, next);
    }
  },

  /** Add a new pending upload or deletion request. */
  async createRequest({ supabase, request_type, card_id = null, card_title, category = '', payload = {}, reason = '', requested_by_name = 'Collector', requested_by_email = '' }) {
    const item = {
      id: generateId(request_type === 'upload' ? 'UPL' : 'DEL'),
      request_type,
      status: 'pending',
      card_id,
      card_title: String(card_title || 'Untitled Card').trim(),
      category: String(category || '').toLowerCase().trim(),
      payload,
      reason: String(reason || '').trim(),
      requested_by_name: String(requested_by_name || 'Collector').trim(),
      requested_by_email: String(requested_by_email || '').trim().toLowerCase(),
      reviewed_by: '',
      created_at: new Date().toISOString(),
      reviewed_at: null
    };

    const queue = this.readQueue();
    queue.unshift(item);
    this.writeQueue(queue);

    // Best-effort mirror to Supabase moderation_requests table if provisioned
    if (supabase) {
      try {
        const { error } = await supabase.from('moderation_requests').insert([item]);
        if (error) {
          console.warn('[Moderation] Supabase mirror notice:', error.message);
        }
      } catch (_) {}
    }

    return item;
  },

  /** Fetch all requests (merges Supabase if available with local queue). */
  async listRequests(supabase) {
    const local = this.readQueue();
    const byId = new Map(local.map(item => [item.id, item]));

    if (supabase) {
      try {
        const { data, error } = await supabase
          .from('moderation_requests')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(100);
        if (!error && Array.isArray(data)) {
          data.forEach(row => {
            if (!byId.has(row.id)) byId.set(row.id, row);
          });
        }
      } catch (_) {}
    }

    return Array.from(byId.values()).sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  },

  async getRequestById(id, supabase) {
    const local = this.readQueue();
    const found = local.find(r => r.id === id);
    if (found) return found;

    if (supabase) {
      try {
        const { data, error } = await supabase.from('moderation_requests').select('*').eq('id', id).single();
        if (!error && data) return data;
      } catch (_) {}
    }
    return null;
  },

  async updateStatus(id, status, reviewedBy, supabase, extra = {}) {
    const now = new Date().toISOString();
    const queue = this.readQueue();
    const idx = queue.findIndex(r => r.id === id);
    let updated = null;

    if (idx !== -1) {
      queue[idx] = { ...queue[idx], status, reviewed_by: reviewedBy || 'Admin', reviewed_at: now, ...extra };
      updated = queue[idx];
      this.writeQueue(queue);
    }

    if (supabase) {
      try {
        await supabase
          .from('moderation_requests')
          .update({ status, reviewed_by: reviewedBy || 'Admin', reviewed_at: now })
          .eq('id', id);
      } catch (_) {}
    }

    return updated;
  }
};

module.exports = ModerationStore;
