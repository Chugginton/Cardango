/**
 * lib/card_publisher.js
 * Shared helpers to publish approved cards and delete cards across Supabase,
 * local fallback storage, and the P2P trade listings wheel.
 */

const supabase = require('./supabase');
const ModerationStore = require('./moderation');
const TradesService = require('../trades_service');

function buildBaseUrl(req, port) {
  const protocol = (req && req.headers && req.headers['x-forwarded-proto']) || 'http';
  const host = (req && req.headers && req.headers['host']) || `localhost:${port || process.env.PORT || 3000}`;
  return `${protocol}://${host}`;
}

/** Create trade wheel listing + send listing email if card opted into trading. */
function maybeCreateTradeListing(card, meta, priceInr, req, port) {
  if (meta.is_in_trade !== true && meta.is_in_trade !== 'true') return;
  const baseUrl = buildBaseUrl(req, port);
  const listing = TradesService.addTradeListing({
    cardId: card.id || Date.now(),
    cardName: card.title,
    cardPrice: Number(priceInr || card.price_usd || 1000),
    cardPriceEth: card.price_eth,
    image: card.image_url,
    traderName: (meta.owner_name || 'Verified Collector').trim(),
    traderEmail: (meta.owner_email || 'collector@cardango.com').trim(),
    traderRole: (meta.owner_role || 'Vault Verified • Uploader').trim()
  });

  TradesService.sendTradeListingEmail({ card: listing, userEmail: meta.owner_email, baseUrl });
}

/** Publish an approved card payload into Supabase `cards` (with local fallback). */
async function publishApprovedCard(payload, req, port) {
  const newCard = {
    title: String(payload.title).trim(),
    category: String(payload.category).toLowerCase().trim(),
    price_usd: Number(payload.price_usd),
    price_eth: Number(payload.price_eth || 0),
    image_url: payload.image_url,
    is_in_carousel: Boolean(payload.is_in_carousel),
    is_spotlight: Boolean(payload.is_spotlight),
    description: String(payload.description || 'Authentic collectible slab.').trim()
  };

  let savedCard = null;
  let savedInSupabase = false;
  let supabaseError = null;
  let duplicatePrevented = false;

  try {
    const { data: existing } = await supabase
      .from('cards')
      .select('*')
      .ilike('title', newCard.title)
      .eq('category', newCard.category)
      .limit(1);

    if (existing && existing.length > 0) {
      savedCard = existing[0];
      savedInSupabase = true;
      duplicatePrevented = true;
    } else {
      const { data, error } = await supabase.from('cards').insert([newCard]).select();
      if (error) throw error;
      savedCard = (data && data[0]) ? data[0] : newCard;
      savedInSupabase = true;
    }
  } catch (err) {
    supabaseError = err.message;
    console.warn('[CardPublisher] Supabase insert fallback:', err.message);
    savedCard = ModerationStore.addFallbackCard(newCard);
  }

  maybeCreateTradeListing(savedCard, payload, newCard.price_usd, req, port);
  return { card: savedCard, savedInSupabase, supabaseError, duplicatePrevented };
}

/** Delete a card from Supabase `cards`, fallback file, and trade wheel listings. */
async function deletePublishedCard({ cardId, title }) {
  let deletedFromSupabase = false;
  let supabaseError = null;

  try {
    if (cardId != null && String(cardId).trim() !== '' && /^\d+$/.test(String(cardId).trim())) {
      const { error } = await supabase.from('cards').delete().eq('id', Number(cardId));
      if (error) throw error;
      deletedFromSupabase = true;
    }
    if (title && String(title).trim()) {
      const { error } = await supabase.from('cards').delete().ilike('title', String(title).trim());
      if (!error) deletedFromSupabase = true;
    }
  } catch (err) {
    supabaseError = err.message;
    console.warn('[CardPublisher] Supabase delete notice:', err.message);
  }

  ModerationStore.removeFallbackCard(cardId, title);
  if (typeof TradesService.removeTradeListing === 'function') {
    TradesService.removeTradeListing(cardId, title);
  }

  return { deletedFromSupabase, supabaseError };
}

module.exports = { publishApprovedCard, deletePublishedCard };
