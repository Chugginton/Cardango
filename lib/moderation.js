/**
 * lib/moderation.js
 * Pure PostgreSQL (Supabase) queue for upload approvals & deletion requests.
 * No local JSON files. All columns stored as relational SQL columns.
 */

const crypto = require('crypto');

function generateId(prefix) {
  return `${prefix}-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
}

function formatModerationError(err) {
  const msg = (err && err.message) || String(err);
  if (msg.includes('moderation_requests')) {
    return 'PostgreSQL table public.moderation_requests is missing or outdated. Run schema_supabase.sql in Supabase SQL Editor.';
  }
  return msg;
}

const ModerationStore = {
  /** Insert a new pending upload or deletion request into Supabase PostgreSQL. */
  async createRequest({ supabase, request_type, card_id = null, card_title, category = '', payload = {}, reason = '', requested_by_name = 'Collector', requested_by_email = '' }) {
    const row = {
      id: generateId(request_type === 'upload' ? 'UPL' : 'DEL'),
      request_type,
      status: 'pending',
      card_id: card_id != null && /^\d+$/.test(String(card_id)) ? Number(card_id) : null,
      card_title: String(card_title || 'Untitled Card').trim(),
      category: String(category || payload.category || '').toLowerCase().trim(),
      price_usd: Number(payload.price_usd || 0),
      price_eth: Number(payload.price_eth || 0),
      image_url: String(payload.image_url || ''),
      is_in_carousel: Boolean(payload.is_in_carousel),
      is_spotlight: Boolean(payload.is_spotlight),
      description: String(payload.description || ''),
      is_in_trade: Boolean(payload.is_in_trade),
      owner_id: String(payload.owner_id || ''),
      owner_name: String(payload.owner_name || requested_by_name || ''),
      owner_email: String(payload.owner_email || requested_by_email || '').toLowerCase(),
      owner_role: String(payload.owner_role || ''),
      reason: String(reason || '').trim(),
      requested_by_name: String(requested_by_name || 'Collector').trim(),
      requested_by_email: String(requested_by_email || '').trim().toLowerCase(),
      reviewed_by: '',
      created_at: new Date().toISOString(),
      reviewed_at: null
    };

    const { data, error } = await supabase
      .from('moderation_requests')
      .insert([row])
      .select()
      .single();

    if (error) {
      throw new Error(formatModerationError(error));
    }
    return data || row;
  },

  /** List moderation requests from Supabase PostgreSQL. */
  async listRequests(supabase, { status = null } = {}) {
    let query = supabase
      .from('moderation_requests')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(150);

    if (status) {
      query = query.eq('status', status);
    }

    const { data, error } = await query;
    if (error) {
      throw new Error(formatModerationError(error));
    }
    return Array.isArray(data) ? data : [];
  },

  async getRequestById(id, supabase) {
    const { data, error } = await supabase
      .from('moderation_requests')
      .select('*')
      .eq('id', id)
      .single();

    if (error) {
      if (error.code === 'PGRST116') return null;
      throw new Error(formatModerationError(error));
    }
    return data || null;
  },

  async updateStatus(id, status, reviewedBy, supabase) {
    const now = new Date().toISOString();
    const { data, error } = await supabase
      .from('moderation_requests')
      .update({
        status,
        reviewed_by: reviewedBy || 'Admin',
        reviewed_at: now
      })
      .eq('id', id)
      .select()
      .single();

    if (error) {
      throw new Error(formatModerationError(error));
    }
    return data;
  }
};

module.exports = ModerationStore;
