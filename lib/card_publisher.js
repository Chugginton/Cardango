/**
 * lib/card_publisher.js
 * Pure Supabase PostgreSQL helpers to publish approved cards and delete cards
 * across `public.cards` and `public.trade_listings`. Zero local JSON files.
 */

const supabase = require('./supabase');
const TradesService = require('../trades_service');
const { invalidateCatalogCaches } = require('./cache');

function buildBaseUrl(req, port) {
  const protocol = (req && req.headers && req.headers['x-forwarded-proto']) || 'http';
  const host = (req && req.headers && req.headers['host']) || `localhost:${port || process.env.PORT || 3000}`;
  return `${protocol}://${host}`;
}

/** Publish an approved moderation row into Supabase `public.cards` (+ `public.trade_listings` if enabled). */
async function publishApprovedCard(row, req, port) {
  const newCard = {
    title: String(row.card_title || row.title || '').trim(),
    category: String(row.category || '').toLowerCase().trim(),
    price_usd: Number(row.price_usd || 0),
    price_eth: Number(row.price_eth || 0),
    image_url: row.image_url,
    is_in_carousel: Boolean(row.is_in_carousel),
    is_spotlight: Boolean(row.is_spotlight),
    description: String(row.description || 'Authentic collectible slab.').trim()
  };

  let savedCard = null;
  let duplicatePrevented = false;

  const { data: existing, error: existErr } = await supabase
    .from('cards')
    .select('*')
    .ilike('title', newCard.title)
    .eq('category', newCard.category)
    .limit(1);

  if (existErr) throw existErr;

  if (existing && existing.length > 0) {
    savedCard = existing[0];
    duplicatePrevented = true;
  } else {
    const { data, error } = await supabase.from('cards').insert([newCard]).select();
    if (error) throw error;
    savedCard = (data && data[0]) ? data[0] : newCard;
  }

  if (row.is_in_trade === true || row.is_in_trade === 'true') {
    const baseUrl = buildBaseUrl(req, port);
    const listing = await TradesService.addTradeListing(supabase, {
      cardId: savedCard.id,
      cardName: savedCard.title,
      cardPrice: Number(newCard.price_usd || 1000),
      cardPriceEth: savedCard.price_eth,
      image: savedCard.image_url,
      traderName: (row.owner_name || row.requested_by_name || 'Verified Collector').trim(),
      traderEmail: (row.owner_email || row.requested_by_email || 'collector@cardango.com').trim(),
      traderRole: (row.owner_role || 'Vault Verified • Uploader').trim()
    });
    if (listing) {
      TradesService.sendTradeListingEmail({ card: listing, userEmail: listing.trader_email, baseUrl });
    }
  }

  invalidateCatalogCaches();
  if (process.env.GEMINI_API_KEY) {
    setImmediate(() => {
      try {
        const { syncKnowledgeBase } = require('./rag');
        syncKnowledgeBase({ includeBuiltInDocs: false, includeCards: true }).catch(() => {});
      } catch (_) {}
    });
  }
  return { card: savedCard, savedInSupabase: true, duplicatePrevented };
}

/** Delete a card from Supabase `public.cards` and `public.trade_listings`. */
async function deletePublishedCard({ cardId, title }) {
  let deletedFromSupabase = false;

  if (cardId != null && String(cardId).trim() !== '' && /^\d+$/.test(String(cardId).trim())) {
    const { error } = await supabase.from('cards').delete().eq('id', Number(cardId));
    if (error) throw error;
    deletedFromSupabase = true;
  }
  if (title && String(title).trim()) {
    const { error } = await supabase.from('cards').delete().ilike('title', String(title).trim());
    if (error) throw error;
    deletedFromSupabase = true;
  }

  await TradesService.removeTradeListing(supabase, cardId, title);
  invalidateCatalogCaches();
  if (process.env.GEMINI_API_KEY) {
    setImmediate(() => {
      try {
        const { syncKnowledgeBase } = require('./rag');
        syncKnowledgeBase({ includeBuiltInDocs: false, includeCards: true }).catch(() => {});
      } catch (_) {}
    });
  }
  return { deletedFromSupabase };
}

module.exports = { publishApprovedCard, deletePublishedCard };
