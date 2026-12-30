/**
 * lib/rag.js
 * Free-tier RAG pipeline using Supabase PostgreSQL (pgvector) + Gemini API (@google/genai).
 * - Uses gemini-embedding-001 (768 dims, L2-normalized) for semantic indexing & query vectors.
 * - Uses gemini-2.5-flash for concise answers grounded strictly in retrieved CARDANGO chunks.
 * - Uses content_hash deduplication + TTL response caching so normal pages stay fast.
 */

const crypto = require('crypto');
const { GoogleGenAI } = require('@google/genai');
const supabase = require('./supabase');
const { kbAnswerCache } = require('./cache');

const EMBEDDING_MODEL = 'gemini-embedding-001';
const EMBEDDING_DIM = 768;
const GENERATION_MODEL = process.env.GEMINI_MODEL || 'gemini-2.5-flash';

function getAiClient() {
  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey) return null;
  return new GoogleGenAI({ apiKey });
}

function l2Normalize(values) {
  let sumSq = 0;
  for (let i = 0; i < values.length; i++) sumSq += values[i] * values[i];
  const norm = Math.sqrt(sumSq);
  if (!norm) return values;
  return values.map(v => Number((v / norm).toFixed(7)));
}

function toVectorString(values) {
  return `[${values.join(',')}]`;
}

function sha256(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function chunkText(text, maxChars = 750, overlap = 120) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + maxChars, clean.length);
    if (end < clean.length) {
      const breakIdx = Math.max(clean.lastIndexOf('\n', end), clean.lastIndexOf('. ', end));
      if (breakIdx > start + Math.floor(maxChars * 0.45)) {
        end = breakIdx + 1;
      }
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    start = Math.max(0, end - overlap);
  }
  return chunks;
}

async function embedText(text, taskType = 'RETRIEVAL_DOCUMENT', title = '') {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in .env or Render environment.');
  }

  const config = {
    outputDimensionality: EMBEDDING_DIM,
    taskType
  };
  if (taskType === 'RETRIEVAL_DOCUMENT' && title) {
    config.title = String(title).slice(0, 120);
  }

  const response = await ai.models.embedContent({
    model: EMBEDDING_MODEL,
    contents: String(text || '').slice(0, 6000),
    config
  });

  const values = response && response.embeddings && response.embeddings[0] && response.embeddings[0].values;
  if (!Array.isArray(values) || values.length === 0) {
    throw new Error('Gemini returned an empty embedding vector.');
  }
  return l2Normalize(values);
}

/** Built-in CARDANGO marketplace guides indexed for user Q&A. */
function getBuiltInDocs() {
  return [
    {
      id: 'guide-escrow-trades',
      source_type: 'guide',
      title: 'CARDANGO P2P Escrow Trading Guide',
      url: 'trade.html',
      content: [
        'CARDANGO supports peer-to-peer trading card swaps through Escrow.',
        'How to propose a trade: Open trade.html (Trade page) or click Propose swap on any card in marketplace.html. Select a card you want to offer, confirm the owner email, optionally add a cash sweetener in INR or a note, and submit.',
        'Both parties receive email notifications with 1-click Accept or Decline verification links backed by confirmation tokens in Supabase PostgreSQL.',
        'A trade becomes confirmed only when the target card owner accepts it.'
      ].join('\n')
    },
    {
      id: 'guide-upload-camera',
      source_type: 'guide',
      title: 'Uploading Cards & Live Camera Capture',
      url: 'upload.html',
      content: [
        'Collectors must sign in before submitting a card on upload.html.',
        'Images can be uploaded in three ways: click Live Camera to photograph a physical card with your webcam or mobile camera using the 5:7 alignment frame, upload an image file (PNG, JPG, WEBP, GIF), or paste a web image URL.',
        'All submitted cards enter the Supabase moderation_requests queue and are only published to the live catalog once the Admin accepts them in admin.html.',
        'Collectors can also enable ASCII cipher cover on rare cards so they appear behind a dot-matrix veil until clicked.'
      ].join('\n')
    },
    {
      id: 'guide-categories-catalog',
      source_type: 'guide',
      title: 'Supported Card Categories & Packs',
      url: 'marketplace.html',
      content: [
        'CARDANGO Catalog supports 20 categories accessible from the e-commerce Category dropdown on marketplace.html:',
        'Packs & Sealed Boxes: Pack of 10 cards (pack-10), Pack of 20 cards (pack-20), Sealed booster box (booster-box), Mystery card box (mystery-box), Starter deck box (starter-deck).',
        'Cars, Bikes & Sports: Cars & supercars (supercars), Bike & superbike cards (bikes), F1 & motorsport cards (f1), Cricket cards (cricket), Football cards (football).',
        'Anime, TCG & Tech: Pokemon cards (pokemon), Anime & manga cards (anime), Dev & tech cards (dev), Yu-Gi-Oh! / MTG / TCG (tcg), Marvel & comics cards (marvel), Gaming & esports cards (gaming).',
        'Special & Rare: PSA / graded slabs (graded), Limited edition & signed (limited), Vintage & retro cards (vintage), Hentai cards 18+ (hentai).',
        'All prices on CARDANGO are displayed in Indian Rupees (INR) alongside optional ETH equivalents.'
      ].join('\n')
    },
    {
      id: 'guide-deletions-moderation',
      source_type: 'guide',
      title: 'Card Deletion & Admin Moderation Policy',
      url: 'admin.html',
      content: [
        'Regular collectors cannot delete published cards directly from the catalog.',
        'Clicking Request deletion on a card creates a deletion request in Supabase moderation_requests and emails the Admin.',
        'Only the verified Admin can approve or reject card uploads and deletion requests inside admin.html.'
      ].join('\n')
    }
  ];
}

/** Upsert one document into kb_documents + kb_chunks if content_hash changed. */
async function upsertDocument({ id, source_type = 'guide', title, url = '', content }) {
  const hash = sha256(`${title}\n${url}\n${content}`);

  const { data: existingDoc } = await supabase
    .from('kb_documents')
    .select('id, content_hash')
    .eq('id', id)
    .single();

  if (existingDoc && existingDoc.content_hash === hash) {
    return { id, status: 'unchanged', chunks: 0 };
  }

  const chunks = chunkText(content);
  if (chunks.length === 0) return { id, status: 'skipped', chunks: 0 };

  const chunkRows = [];
  for (let i = 0; i < chunks.length; i++) {
    const embedding = await embedText(
      `Title: ${title}\nCategory/Type: ${source_type}\n\n${chunks[i]}`,
      'RETRIEVAL_DOCUMENT',
      title
    );
    chunkRows.push({
      doc_id: id,
      chunk_index: i,
      title,
      source_type,
      source_url: url,
      content: chunks[i],
      embedding: toVectorString(embedding)
    });
  }

  const { error: docErr } = await supabase
    .from('kb_documents')
    .upsert([{
      id,
      source_type,
      title,
      url,
      content_hash: hash,
      updated_at: new Date().toISOString()
    }], { onConflict: 'id' });

  if (docErr) throw docErr;

  // Replace previous chunks for this doc cleanly
  const { error: delErr } = await supabase.from('kb_chunks').delete().eq('doc_id', id);
  if (delErr) throw delErr;

  const { error: insErr } = await supabase.from('kb_chunks').insert(chunkRows);
  if (insErr) throw insErr;

  kbAnswerCache.clear();
  return { id, status: 'indexed', chunks: chunkRows.length };
}

/** Sync built-in guides and all published public.cards rows into Supabase pgvector. */
async function syncKnowledgeBase({ includeBuiltInDocs = true, includeCards = true } = {}) {
  if (!getAiClient()) {
    throw new Error('GEMINI_API_KEY is missing. Add GEMINI_API_KEY to .env to enable Knowledge Base sync.');
  }

  const docs = [];
  if (includeBuiltInDocs) {
    docs.push(...getBuiltInDocs());
  }

  let liveCardIds = new Set();
  if (includeCards) {
    const { data: cards, error } = await supabase
      .from('cards')
      .select('id, title, category, price_usd, price_eth, is_spotlight, description')
      .order('id', { ascending: true });
    if (error) throw error;

    for (const c of (cards || [])) {
      const docId = `card-${c.id}`;
      liveCardIds.add(docId);
      docs.push({
        id: docId,
        source_type: 'card',
        title: c.title,
        url: `card-detail.html?id=${c.id}`,
        content: [
          `Card Title: ${c.title}`,
          `Category: ${c.category}`,
          `Price: ₹${Math.round(Number(c.price_usd || 0)).toLocaleString('en-IN')} (${Number(c.price_eth || 0)} ETH)`,
          `ASCII Cover Enabled: ${c.is_spotlight ? 'Yes' : 'No'}`,
          `Description: ${c.description || 'Authentic collectible slab.'}`
        ].join('\n')
      });
    }

    if (cards && cards.length > 0) {
      const sortedByPrice = [...cards].sort((a, b) => Number(a.price_usd || 0) - Number(b.price_usd || 0));
      docs.push({
        id: 'catalog-price-index',
        source_type: 'guide',
        title: 'Complete Live Catalog Price List',
        url: 'marketplace.html',
        content: [
          `Total Published Cards: ${cards.length}`,
          ...sortedByPrice.map(c => `- ${c.title} (Category: ${c.category}) — ₹${Math.round(Number(c.price_usd || 0))} (${Number(c.price_eth || 0)} ETH)`)
        ].join('\n')
      });
    }

    // Remove deleted cards from kb_documents if no longer in public.cards
    const { data: existingCardDocs } = await supabase
      .from('kb_documents')
      .select('id')
      .eq('source_type', 'card');
    const staleIds = (existingCardDocs || []).map(d => d.id).filter(id => !liveCardIds.has(id));
    if (staleIds.length > 0) {
      await supabase.from('kb_documents').delete().in('id', staleIds);
    }
  }

  let indexed = 0;
  let unchanged = 0;
  let totalChunks = 0;

  for (const doc of docs) {
    const res = await upsertDocument(doc);
    if (res.status === 'indexed') {
      indexed++;
      totalChunks += res.chunks;
    } else if (res.status === 'unchanged') {
      unchanged++;
    }
  }

  kbAnswerCache.clear();
  return {
    success: true,
    totalDocuments: docs.length,
    indexedDocuments: indexed,
    unchangedDocuments: unchanged,
    newChunksWritten: totalChunks
  };
}

/** Query Supabase pgvector + generate grounded answer with citations via Gemini Flash. */
async function askKnowledgeBase(question) {
  const cleanQuestion = String(question || '').trim();
  if (!cleanQuestion) {
    throw new Error('Please enter a question.');
  }
  if (cleanQuestion.length > 500) {
    throw new Error('Question must be 500 characters or less.');
  }

  const ai = getAiClient();
  if (!ai) {
    throw new Error('Knowledge Base AI is not configured yet (missing GEMINI_API_KEY).');
  }

  const cacheKey = cleanQuestion.toLowerCase();
  const { value, cacheHit } = await kbAnswerCache.getOrLoad(cacheKey, async () => {
    const queryVec = await embedText(cleanQuestion, 'RETRIEVAL_QUERY');

    const { data: matches, error } = await supabase.rpc('match_kb_chunks', {
      query_embedding: toVectorString(queryVec),
      match_count: 5,
      min_similarity: 0.25
    });

    if (error) {
      throw new Error('Vector search error: ' + error.message);
    }

    const rows = Array.isArray(matches) ? matches : [];
    if (rows.length === 0) {
      return {
        answer: 'I could not find matching details in the CARDANGO Knowledge Base yet. Try syncing the catalog from the Admin Console or asking about card categories, prices, camera uploads, or escrow swaps.',
        citations: [],
        model: GENERATION_MODEL
      };
    }

    const contextBlock = rows
      .map((r, idx) => `[Source ${idx + 1}] (${r.source_type}: ${r.title})\n${r.content}`)
      .join('\n\n---\n\n');

    const prompt = [
      'You are the CARDANGO Vault Assistant for a trading card marketplace.',
      'Answer the user question concisely using ONLY the retrieved context below.',
      'If listing cards or prices, always show exact titles and INR (₹) prices from the context.',
      'If the context does not contain the answer, say clearly what is missing without inventing cards or rules.',
      '',
      'RETRIEVED CONTEXT:',
      contextBlock,
      '',
      `USER QUESTION: ${cleanQuestion}`
    ].join('\n');

    const genRes = await ai.models.generateContent({
      model: GENERATION_MODEL,
      contents: prompt
    });

    const answerText = (genRes && genRes.text) ? String(genRes.text).trim() : 'No response generated.';

    const seenDocs = new Set();
    const citations = [];
    for (const r of rows) {
      if (seenDocs.has(r.doc_id)) continue;
      seenDocs.add(r.doc_id);
      citations.push({
        id: r.doc_id,
        title: r.title,
        type: r.source_type,
        url: r.source_url || '',
        similarity: Number((r.similarity || 0).toFixed(3))
      });
    }

    return {
      answer: answerText,
      citations,
      model: GENERATION_MODEL
    };
  });

  return { ...value, cacheHit };
}

async function getKnowledgeBaseStatus() {
  const aiConfigured = Boolean((process.env.GEMINI_API_KEY || '').trim());
  try {
    const [{ count: docCount }, { count: chunkCount }] = await Promise.all([
      supabase.from('kb_documents').select('*', { count: 'exact', head: true }),
      supabase.from('kb_chunks').select('*', { count: 'exact', head: true })
    ]);
    return {
      enabled: aiConfigured,
      vectorStore: 'Supabase PostgreSQL (pgvector HNSW)',
      embeddingModel: EMBEDDING_MODEL,
      generationModel: GENERATION_MODEL,
      indexedDocuments: docCount || 0,
      indexedChunks: chunkCount || 0
    };
  } catch (err) {
    return {
      enabled: aiConfigured,
      vectorStore: 'Supabase PostgreSQL (pgvector)',
      indexedDocuments: 0,
      indexedChunks: 0,
      error: err.message
    };
  }
}

module.exports = {
  chunkText,
  l2Normalize,
  upsertDocument,
  syncKnowledgeBase,
  askKnowledgeBase,
  getKnowledgeBaseStatus
};
