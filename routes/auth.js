/**
 * routes/auth.js
 * Pure PostgreSQL (Supabase) Authentication & User Sync routes:
 *   GET  /api/health
 *   POST /api/auth/register
 *   POST /api/auth/login
 *   GET  /api/auth/me
 *   POST /api/auth/logout
 *   GET  /api/user/sync
 *   POST /api/user/sync
 */

const crypto = require('crypto');
const supabase = require('../lib/supabase');
const { readBody, getBearerToken, json } = require('../lib/middleware');
const { isAdminEmail, issueAdminToken } = require('../lib/admin');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, key] = storedHash.split(':');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  if (derived.length !== key.length) return false;
  return crypto.timingSafeEqual(Buffer.from(derived), Buffer.from(key));
}

async function createSession(user) {
  const token = crypto.randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
  const { error } = await supabase.from('collector_sessions').insert([{
    token,
    user_id: user.id,
    user_email: user.email,
    user_name: user.name,
    user_role: user.role || 'Verified Collector',
    user_avatar: user.avatar || '',
    balance_usd: Number(user.balanceUsd || 1500),
    balance_eth: Number(user.balanceEth || 0.52),
    expires_at: expiresAt
  }]);

  if (error) {
    throw new Error('PostgreSQL session error (run schema_supabase.sql): ' + error.message);
  }
  return token;
}

async function getSessionUser(token) {
  if (!token) return null;
  const { data, error } = await supabase
    .from('collector_sessions')
    .select('*')
    .eq('token', token)
    .single();

  if (error || !data) return null;
  if (data.expires_at && new Date(data.expires_at).getTime() < Date.now()) {
    await supabase.from('collector_sessions').delete().eq('token', token);
    return null;
  }

  return {
    id: data.user_id,
    name: data.user_name,
    email: data.user_email,
    role: data.user_role,
    avatar: data.user_avatar || '',
    balanceUsd: Number(data.balance_usd || 1500),
    balanceEth: Number(data.balance_eth || 0.52)
  };
}

async function handle(req, res, pathname) {
  // ── Health check (checks PostgreSQL connection) ───────────────────────────
  if (req.method === 'GET' && (pathname === '/api/health' || pathname === '/health')) {
    let dbConnected = false;
    try {
      const { error } = await supabase.from('cards').select('id', { head: true, count: 'exact' });
      dbConnected = !error;
    } catch (_) {}
    json(res, 200, {
      status: 'ok',
      database: 'PostgreSQL (Supabase)',
      connected: dbConnected,
      uptime: process.uptime(),
      timestamp: new Date().toISOString()
    });
    return true;
  }

  // ── Register ──────────────────────────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/api/auth/register') {
    try {
      const payload  = JSON.parse(await readBody(req) || '{}');
      const name     = (payload.name     || '').trim();
      const email    = (payload.email    || '').trim().toLowerCase();
      const password = (payload.password || '').trim();
      const avatar   = payload.avatar || '';

      if (!name || !email || !password) {
        json(res, 400, { error: 'Name, email, and password are required' }); return true;
      }
      if (password.length < 6) {
        json(res, 400, { error: 'Password must be at least 6 characters' }); return true;
      }
      if (isAdminEmail(email)) {
        json(res, 403, { error: 'This email is reserved for the CARDANGO Admin.' }); return true;
      }

      const { data: existing } = await supabase
        .from('collector_accounts')
        .select('id')
        .eq('email', email)
        .limit(1);

      if (existing && existing.length > 0) {
        json(res, 400, { error: 'An account with this email already exists' }); return true;
      }

      let supaUserId = `usr_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
      try {
        const { data: authData } = await supabase.auth.signUp({
          email,
          password,
          options: { data: { name, avatar, role: 'Verified Collector' } }
        });
        if (authData && authData.user && authData.user.id) {
          supaUserId = authData.user.id;
        }
      } catch (_) {}

      const accountRow = {
        id: supaUserId,
        name,
        email,
        password_hash: hashPassword(password),
        role: 'Verified Collector',
        avatar,
        balance_usd: 1500,
        balance_eth: 0.52
      };

      const { error: insertErr } = await supabase.from('collector_accounts').insert([accountRow]);
      if (insertErr) {
        throw new Error('PostgreSQL account insert failed (run schema_supabase.sql): ' + insertErr.message);
      }

      const safeUser = {
        id: accountRow.id,
        name: accountRow.name,
        email: accountRow.email,
        role: accountRow.role,
        avatar: accountRow.avatar,
        balanceUsd: accountRow.balance_usd,
        balanceEth: accountRow.balance_eth
      };

      const token = await createSession(safeUser);
      json(res, 201, { success: true, user: safeUser, token });
    } catch (err) {
      json(res, 500, { error: 'Registration error: ' + err.message });
    }
    return true;
  }

  // ── Login ─────────────────────────────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/api/auth/login') {
    try {
      const payload  = JSON.parse(await readBody(req) || '{}');
      const email    = (payload.email    || '').trim().toLowerCase();
      const password = (payload.password || '').trim();

      if (!email || !password) {
        json(res, 400, { error: 'Email and password are required' }); return true;
      }

      let authedUser = null;

      // 1. Try Supabase Auth first
      try {
        const { data, error } = await supabase.auth.signInWithPassword({ email, password });
        if (!error && data && data.user) {
          authedUser = {
            id:         data.user.id,
            name:       data.user.user_metadata?.name || email.split('@')[0],
            email:      data.user.email.toLowerCase(),
            role:       isAdminEmail(data.user.email) ? 'admin' : (data.user.user_metadata?.role || 'Verified Collector'),
            avatar:     data.user.user_metadata?.avatar || '',
            balanceUsd: 2500,
            balanceEth: 0.95
          };
        }
      } catch (_) {}

      // 2. Fallback to PostgreSQL collector_accounts table
      if (!authedUser) {
        const { data: rows, error: acctErr } = await supabase
          .from('collector_accounts')
          .select('*')
          .eq('email', email)
          .limit(1);

        if (!acctErr && rows && rows.length > 0) {
          const row = rows[0];
          if (verifyPassword(password, row.password_hash)) {
            authedUser = {
              id: row.id,
              name: row.name,
              email: row.email,
              role: isAdminEmail(row.email) ? 'admin' : row.role,
              avatar: row.avatar || '',
              balanceUsd: Number(row.balance_usd || 1500),
              balanceEth: Number(row.balance_eth || 0.52)
            };
          }
        }
      }

      if (!authedUser) {
        json(res, 401, { error: 'Invalid email or password' });
        return true;
      }

      const token = await createSession(authedUser);
      const result = { success: true, user: authedUser, token };
      if (authedUser.role === 'admin' || isAdminEmail(authedUser.email)) {
        result.adminToken = issueAdminToken(authedUser.name);
      }
      json(res, 200, result);
    } catch (err) {
      json(res, 500, { error: 'Login error: ' + err.message });
    }
    return true;
  }

  // ── Session check ─────────────────────────────────────────────────────────
  if (req.method === 'GET' && pathname === '/api/auth/me') {
    const token = getBearerToken(req);
    const user = await getSessionUser(token);
    if (user) {
      json(res, 200, {
        success: true,
        user,
        isAdmin: user.role === 'admin' || isAdminEmail(user.email)
      });
    } else {
      json(res, 401, { error: 'Unauthorized or session expired' });
    }
    return true;
  }

  // ── Logout ────────────────────────────────────────────────────────────────
  if (req.method === 'POST' && pathname === '/api/auth/logout') {
    const token = getBearerToken(req);
    if (token) {
      await supabase.from('collector_sessions').delete().eq('token', token);
    }
    json(res, 200, { success: true });
    return true;
  }

  // ── User sync GET (Pure SQL rows in public.collector_items) ───────────────
  if (req.method === 'GET' && pathname === '/api/user/sync') {
    const user = await getSessionUser(getBearerToken(req));
    if (!user) { json(res, 401, { error: 'Unauthorized' }); return true; }

    try {
      const { data: rows, error } = await supabase
        .from('collector_items')
        .select('*')
        .eq('user_id', user.id)
        .order('id', { ascending: true });

      if (error) throw error;
      const toItem = (r) => ({
        id: /^\d+$/.test(String(r.card_id || '')) ? Number(r.card_id) : r.card_id,
        title: r.title,
        category: r.category,
        price: Number(r.price || 0),
        priceEth: Number(r.price_eth || 0),
        image: r.image
      });
      const cart = (rows || []).filter(r => r.item_type === 'cart').map(toItem);
      const collection = (rows || []).filter(r => r.item_type === 'collection').map(toItem);
      json(res, 200, { success: true, cart, collection, orders: [] });
    } catch (err) {
      json(res, 500, { error: err.message });
    }
    return true;
  }

  // ── User sync POST (Pure SQL rows in public.collector_items) ──────────────
  if (req.method === 'POST' && pathname === '/api/user/sync') {
    const user = await getSessionUser(getBearerToken(req));
    if (!user) { json(res, 401, { error: 'Unauthorized' }); return true; }

    try {
      const payload = JSON.parse(await readBody(req) || '{}');
      const typesToSync = [];
      if (Array.isArray(payload.cart)) typesToSync.push(['cart', payload.cart]);
      if (Array.isArray(payload.collection)) typesToSync.push(['collection', payload.collection]);

      for (const [itemType, items] of typesToSync) {
        await supabase.from('collector_items').delete().eq('user_id', user.id).eq('item_type', itemType);
        if (items.length > 0) {
          const rows = items.map(item => ({
            user_id: user.id,
            item_type: itemType,
            card_id: String(item.id || ''),
            title: String(item.title || item.name || 'Card'),
            category: String(item.category || ''),
            price: Number(item.price || 0),
            price_eth: Number(item.priceEth || 0),
            image: String(item.image || item.imageUrl || '')
          }));
          const { error } = await supabase.from('collector_items').insert(rows);
          if (error) throw error;
        }
      }
      json(res, 200, { success: true });
    } catch (err) {
      json(res, 400, { error: err.message });
    }
    return true;
  }

  return false;
}

module.exports = { handle };
