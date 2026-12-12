import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { GoogleGenAI, Type } from '@google/genai';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function resolveServerPort(): number {
  const argIdx = process.argv.findIndex(
    (a) => a === '--port' || a.startsWith('--port=')
  );
  if (argIdx !== -1) {
    const raw = process.argv[argIdx].includes('=')
      ? process.argv[argIdx].split('=')[1]
      : process.argv[argIdx + 1];
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  const envPort = Number(process.env.PORT);
  const nginxPort = Number(process.env.NGINX_PORT);
  if (
    process.env.NODE_ENV !== 'production' &&
    (!Number.isFinite(envPort) || envPort <= 0 || (nginxPort > 0 && envPort === nginxPort))
  ) {
    const appPort = Number(process.env.DEFAULT_APP_PORT);
    return Number.isFinite(appPort) && appPort > 0 ? appPort : 3000;
  }
  return Number.isFinite(envPort) && envPort > 0 ? envPort : 3000;
}

const app = express();
const PORT = resolveServerPort();

app.use(express.json({ limit: '10mb' }));

// Cross-Origin Resource Sharing (CORS) & Preflight handling for Cloudflare / edge deployments
app.use((req, res, next) => {
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-gos-token');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  next();
});

// Shared server-side Gemini client helper
function getGeminiClient(customApiKey?: string): GoogleGenAI | null {
  const key = customApiKey || process.env.GEMINI_API_KEY;
  if (!key) return null;
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// ---------------------------------------------------------------------------
// Server API Routes for Gemini
// ---------------------------------------------------------------------------

// Check server-side Gemini key availability
app.get('/api/gemini/status', (_req, res) => {
  const hasServerKey = !!process.env.GEMINI_API_KEY;
  res.json({
    available: hasServerKey,
    defaultModel: 'gemini-3.1-flash-lite',
  });
});

// Topic clustering & editorial title extraction using gemini-3.1-flash-lite
app.post('/api/gemini/cluster', async (req, res) => {
  try {
    const { samplePosts, dateRange, apiKey: customKey } = req.body;
    const ai = getGeminiClient(customKey);

    if (!ai) {
      return res.status(400).json({
        error: 'Gemini API key is not configured. Please attach a key in Settings > Secrets or provide a key in the app.',
      });
    }

    if (!Array.isArray(samplePosts) || samplePosts.length === 0) {
      return res.json({ clusters: [] });
    }

    const prompt = `You are an expert news intelligence analyst.
Analyze these ${samplePosts.length} Telegram posts (some entries include "additionalSnippets", "clusterKeywords", and "clusterPostCount" representing multiple already-grouped posts) from time range "${dateRange}".
Task:
1. Cluster related posts into distinct high-impact news topics or thematic developments based on semantic meaning, news events, and link preview metadata.
2. For each cluster, write:
   - "title": A concise, informative, human-grade editorial headline (6 to 12 words, title case) strictly grounded in the shared consensus topic across ALL posts (including "additionalSnippets") in the cluster. Reflect the key person, entity, action, or fact. Do NOT use generic labels like "Tech News", editorial rubric prefixes ("Breaking:", "快讯："), or peripheral details from a single outlier post.
   - "titleZh": If the title is NOT in Chinese (including English, Russian, Arabic, Japanese, Korean, French, German, Spanish, etc.), provide an accurate, natural Simplified Chinese translation of the title. Only if the title is already in Chinese, set this to null.
   - "summary": A crisp 1-2 sentence briefing of the topic covering the shared consensus across the cluster.
   - "category": One of "Tech", "Business", "World", "Crypto", "Science", "Culture", "Security", or "General".
   - "sentiment": Overall sentiment of the grouped posts — strictly one of "positive", "neutral", or "negative".
   - "sentimentScore": Numeric polarity score from -1.0 (strongly negative) to 1.0 (strongly positive), with values near 0 for neutral.
   - "keywords": 3 to 5 key entity keywords or hashtags.
   - "persons": Up to 2 key person names mentioned.
   - "entities": Up to 3 key organizations, products, or tokens.
   - "facts": Up to 2 key metrics, numbers, or verified facts.
   - "options": Key choices, poll questions, or viewpoints debated (if applicable).
   - "postIds": Array of post IDs belonging to this cluster.
Output MUST be a valid JSON array of clusters:
[
  {
    "title": "string",
    "titleZh": "string or null",
    "summary": "string",
    "category": "string",
    "sentiment": "positive | neutral | negative",
    "sentimentScore": 0.0,
    "keywords": ["string"],
    "persons": ["string"],
    "entities": ["string"],
    "facts": ["string"],
    "options": ["string"],
    "postIds": ["string"]
  }
]`;

    const response = await ai.models.generateContent({
      model: 'gemini-3.1-flash-lite',
      contents: [
        {
          parts: [
            { text: prompt },
            { text: JSON.stringify(samplePosts) },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
      },
    });

    const rawText = response.text || '[]';
    let parsed: any[] = [];
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = [];
    }

    res.json({ clusters: Array.isArray(parsed) ? parsed : [] });
  } catch (error: any) {
    console.error('Gemini cluster error:', error);
    res.status(500).json({
      error: error?.message || 'Failed to cluster posts with Gemini',
    });
  }
});

// Explorer Feed Briefing summarization using gemini-3.1-flash-lite
app.all('/api/gemini/briefing', async (req, res) => {
  res.header('Allow', 'POST, HEAD, OPTIONS');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  if (req.method === 'HEAD') {
    return res.status(200).end();
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const {
      channelName,
      channelTitle,
      posts: rawPosts,
      language = 'en',
      apiKey: customKey,
    } = req.body || {};

    const ai = getGeminiClient(customKey);
    if (!ai) {
      return res.status(400).json({
        error: 'Gemini API key is not configured. Provide a Gemini API key or use the local neural model.',
      });
    }

    if (!Array.isArray(rawPosts) || rawPosts.length === 0) {
      return res.status(400).json({ error: 'No posts provided for briefing.' });
    }

    const inputPosts = rawPosts
      .slice(0, 45)
      .map((p: any, idx: number) => ({
        index: typeof p?.index === 'number' ? p.index : idx,
        date: p?.date ? String(p.date) : '',
        views: typeof p?.views === 'number' ? p.views : undefined,
        forwards: typeof p?.forwards === 'number' ? p.forwards : undefined,
        text: String(p?.text || '').replace(/\s+/g, ' ').trim().slice(0, 600),
      }))
      .filter((p) => p.text.length > 0);

    if (inputPosts.length === 0) {
      return res.status(400).json({ error: 'No textual content found in posts.' });
    }

    const langMap: Record<string, string> = {
      en: 'English',
      'zh-CN': 'Simplified Chinese',
      'zh-TW': 'Traditional Chinese',
      es: 'Spanish',
      ja: 'Japanese',
      ru: 'Russian',
    };
    const targetLanguage = langMap[String(language)] || 'English';
    const channelLabel = String(channelTitle || channelName || 'this Telegram channel').slice(0, 120);

    const systemInstruction = `You are a concise, high-signal intelligence editor writing an executive briefing for the Telegram channel "${channelLabel}".
Write the primary output fields strictly in ${targetLanguage}.
Rules:
1. Ground every claim strictly in the provided posts. Never fabricate events, numbers, or names.
2. "headline": One crisp editorial headline (8–16 words) capturing the central narrative across the fetched posts.
3. "overview": A cohesive 2–3 sentence summary covering the main developments and trajectory of the feed.
4. "keyTakeaways": 3 to 5 distinct, high-value bullet takeaways (each 1 concise sentence, non-redundant). For each takeaway, provide:
   - "point": the concise factual takeaway
   - "topic": a short 1–3 word topic label
   - "postIndices": 1 to 3 exact integer "index" values from the input posts that support this takeaway.
5. "dominantThemes": 3 to 5 concise recurring subjects, entities, or themes (each 1–3 words).
6. "tone": A brief 2–4 word editorial tone label (e.g., "Analytical & technical", "Breaking news", "Community updates").
7. Bilingual Chinese translation: Whenever "headline", "overview", or a takeaway's "point"/"topic" is NOT written in Chinese (e.g., English, Russian, Japanese, Spanish, Arabic, etc.), ALSO provide a natural, accurate Simplified Chinese translation in "headlineZh", "overviewZh", "pointZh", and "topicZh". If the primary text is already written in Chinese, set the corresponding "*Zh" field to an empty string "".`;

    const response = await ai.models.generateContent({
      model: 'gemini-3.1-flash-lite',
      contents: [
        {
          role: 'user',
          parts: [{ text: JSON.stringify({ channel: channelLabel, posts: inputPosts }) }],
        },
      ],
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            headline: { type: Type.STRING },
            headlineZh: { type: Type.STRING },
            overview: { type: Type.STRING },
            overviewZh: { type: Type.STRING },
            keyTakeaways: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  point: { type: Type.STRING },
                  pointZh: { type: Type.STRING },
                  topic: { type: Type.STRING },
                  topicZh: { type: Type.STRING },
                  postIndices: {
                    type: Type.ARRAY,
                    items: { type: Type.INTEGER },
                  },
                },
                required: ['point', 'pointZh', 'topic', 'topicZh', 'postIndices'],
              },
            },
            dominantThemes: {
              type: Type.ARRAY,
              items: { type: Type.STRING },
            },
            tone: { type: Type.STRING },
          },
          required: ['headline', 'headlineZh', 'overview', 'overviewZh', 'keyTakeaways', 'dominantThemes', 'tone'],
        },
      },
    });

    const rawText = (response.text || '{}').trim();
    const parsed = JSON.parse(rawText);

    res.json({
      model: 'gemini-3.1-flash-lite',
      briefing: {
        headline: typeof parsed?.headline === 'string' ? parsed.headline.trim() : '',
        headlineZh: typeof parsed?.headlineZh === 'string' ? parsed.headlineZh.trim() : '',
        overview: typeof parsed?.overview === 'string' ? parsed.overview.trim() : '',
        overviewZh: typeof parsed?.overviewZh === 'string' ? parsed.overviewZh.trim() : '',
        keyTakeaways: Array.isArray(parsed?.keyTakeaways)
          ? parsed.keyTakeaways
              .filter((t: any) => t && typeof t.point === 'string' && t.point.trim())
              .slice(0, 6)
              .map((t: any) => ({
                point: String(t.point).trim(),
                pointZh: typeof t.pointZh === 'string' ? t.pointZh.trim() : '',
                topic: typeof t.topic === 'string' ? t.topic.trim() : '',
                topicZh: typeof t.topicZh === 'string' ? t.topicZh.trim() : '',
                postIndices: Array.isArray(t.postIndices)
                  ? t.postIndices.filter((n: any) => Number.isInteger(n)).slice(0, 4)
                  : [],
              }))
          : [],
        dominantThemes: Array.isArray(parsed?.dominantThemes)
          ? parsed.dominantThemes
              .map((s: any) => (typeof s === 'string' ? s.trim() : ''))
              .filter(Boolean)
              .slice(0, 6)
          : [],
        tone: typeof parsed?.tone === 'string' ? parsed.tone.trim() : '',
      },
    });
  } catch (error: any) {
    console.error('Gemini briefing error:', error);
    const status =
      typeof error?.status === 'number' && error.status >= 400 && error.status < 600
        ? error.status
        : 500;
    res.status(status).json({
      error: error?.message || 'Failed to generate briefing with Gemini 3.1 Flash Lite',
    });
  }
});

// Structured 10-class NER & timestamped 10-class relation extraction using gemini-4-hydrogen
// Supports both POST and GET (plus HEAD/OPTIONS) to prevent 405 Method Not Allowed behind Cloudflare Workers / reverse proxies
app.all('/api/gemini/ner', async (req, res) => {
  res.header('Allow', 'GET, POST, HEAD, OPTIONS');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  if (req.method === 'HEAD') {
    return res.status(200).end();
  }
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  try {
    let rawPosts: any = req.body?.posts;
    let channelName: any = req.body?.channelName;
    let customKey: string | undefined = req.body?.apiKey;

    if (req.method === 'GET' || !rawPosts) {
      if (typeof req.query.payload === 'string' && req.query.payload.trim()) {
        try {
          const decoded = JSON.parse(req.query.payload);
          if (decoded && typeof decoded === 'object') {
            rawPosts = decoded.posts ?? rawPosts;
            channelName = decoded.channelName ?? channelName;
            customKey = decoded.apiKey ?? customKey;
          }
        } catch {
          // ignore malformed payload query param
        }
      }
      if (!rawPosts && typeof req.query.posts === 'string' && req.query.posts.trim()) {
        try {
          rawPosts = JSON.parse(req.query.posts);
        } catch {
          rawPosts = [];
        }
      }
      if (!channelName && typeof req.query.channelName === 'string') {
        channelName = req.query.channelName;
      }
      if (!customKey && typeof req.query.apiKey === 'string') {
        customKey = req.query.apiKey;
      }
    }

    const ai = getGeminiClient(customKey);

    if (!ai) {
      return res.status(400).json({
        error: 'Gemini API key is not configured. Falling back to local extraction.',
      });
    }

    if (!Array.isArray(rawPosts) || rawPosts.length === 0) {
      return res.json({ extractions: [], engine: 'gemini' });
    }

    const inputPosts = rawPosts.slice(0, 30).map((p: any) => ({
      postKey: String(p?.postKey || ''),
      dateLabel: String(p?.dateLabel || ''),
      author: p?.author ? String(p.author) : '',
      text: String(p?.text || '').slice(0, 2400),
    }));

    const systemInstruction = `You are a strict multilingual Named Entity Recognition (NER) and Relation Extraction analyst inspecting posts from channel "${String(channelName || 'unknown')}".
For every input post, extract named entities and directed/undirected relations grounded strictly in the post text.
Allowed nerClass values (exactly 10):
- person: Named human individuals
- organization: Companies, agencies, NGOs, military units, political parties, media outlets
- nation: Sovereign states, territories, governments, geopolitical blocs
- job_position: Executive, governmental, military, judicial, or institutional titles/roles
- location: Cities, provinces, regions, districts, landmarks, geographic features
- address: Street addresses, buildings, bases, ports, airports, embassies, compounds
- event: Named summits, protests, hearings, elections, operations, clashes, disasters
- platform: Online platforms, Telegram channels, @handles, domains, URLs
- asset_law: Bills, laws, treaties, decrees, weapons, software, products, crypto assets
- financial_metric: Monetary sums, percentages, casualty/crowd counts, economic metrics

Allowed relationClass values (exactly 10):
- holds_role (person -> job_position or organization)
- affiliated_with (person/group -> organization or nation)
- located_at (actor/event -> location/address/nation)
- participated_in (actor -> event)
- targets_or_acts_on (actor -> person/organization/nation/address)
- issued_or_authored (actor -> asset_law/statement)
- cooperated_with (actor <-> actor)
- opposed_to (actor <-> actor)
- transferred_or_funded (actor -> asset/organization/nation/metric)
- operated_by (platform/address -> organization/person)

Rules:
1. Canonicalize entity names cleanly (e.g. "US" / "U.S." -> "United States" for canonical, keep exact surface span in name).
2. Always include a concise verbatim quote snippet from that post supporting each entity and relation.
3. Preserve exact postKey values.`;

    const response = await ai.models.generateContent({
      model: 'gemini-4-hydrogen',
      contents: [
        {
          role: 'user',
          parts: [
            { text: JSON.stringify(inputPosts) },
          ],
        },
      ],
      config: {
        systemInstruction,
        responseMimeType: 'application/json',
        responseSchema: {
          type: Type.OBJECT,
          properties: {
            extractions: {
              type: Type.ARRAY,
              items: {
                type: Type.OBJECT,
                properties: {
                  postKey: { type: Type.STRING },
                  entities: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        name: { type: Type.STRING },
                        canonical: { type: Type.STRING },
                        nerClass: { type: Type.STRING },
                        quote: { type: Type.STRING },
                      },
                      required: ['name', 'canonical', 'nerClass', 'quote'],
                    },
                  },
                  relations: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        subject: { type: Type.STRING },
                        subjectClass: { type: Type.STRING },
                        relationClass: { type: Type.STRING },
                        object: { type: Type.STRING },
                        objectClass: { type: Type.STRING },
                        quote: { type: Type.STRING },
                        confidence: { type: Type.NUMBER },
                      },
                      required: [
                        'subject',
                        'subjectClass',
                        'relationClass',
                        'object',
                        'objectClass',
                        'quote',
                        'confidence',
                      ],
                    },
                  },
                },
                required: ['postKey', 'entities', 'relations'],
              },
            },
          },
          required: ['extractions'],
        },
      },
    });

    const parsed = JSON.parse(response.text || '{"extractions":[]}');
    res.json({
      extractions: Array.isArray(parsed?.extractions) ? parsed.extractions : [],
      engine: 'gemini',
    });
  } catch (error: any) {
    console.error('Gemini NER extraction error:', error);
    res.status(500).json({
      error: error?.message || 'Failed to extract entities with Gemini',
    });
  }
});

// General text generation endpoint
app.post('/api/gemini/generate', async (req, res) => {
  try {
    const { prompt, model = 'gemini-3.8-flash', systemInstruction, apiKey: customKey } = req.body;
    const ai = getGeminiClient(customKey);

    if (!ai) {
      return res.status(400).json({ error: 'Gemini API key is not configured.' });
    }

    const config: any = {};
    if (systemInstruction) config.systemInstruction = systemInstruction;

    const response = await ai.models.generateContent({
      model,
      contents: prompt,
      config: Object.keys(config).length > 0 ? config : undefined,
    });

    res.json({ text: response.text });
  } catch (error: any) {
    console.error('Gemini generate error:', error);
    res.status(500).json({ error: error?.message || 'Failed to generate content' });
  }
});

// Streaming generation endpoint (SSE)
app.post('/api/gemini/generate-stream', async (req, res) => {
  try {
    const { prompt, model = 'gemini-3.8-flash', systemInstruction, apiKey: customKey } = req.body;
    const ai = getGeminiClient(customKey);

    if (!ai) {
      return res.status(400).json({ error: 'Gemini API key is not configured.' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');

    const config: any = {};
    if (systemInstruction) config.systemInstruction = systemInstruction;

    const stream = await ai.models.generateContentStream({
      model,
      contents: prompt,
      config: Object.keys(config).length > 0 ? config : undefined,
    });

    for await (const chunk of stream) {
      if (chunk.text) {
        res.write(`data: ${JSON.stringify({ text: chunk.text })}\n\n`);
      }
    }
    res.write('data: [DONE]\n\n');
    res.end();
  } catch (error: any) {
    console.error('Gemini stream error:', error);
    if (!res.headersSent) {
      res.status(500).json({ error: error?.message || 'Streaming failed' });
    } else {
      res.write(`data: ${JSON.stringify({ error: error?.message })}\n\n`);
      res.end();
    }
  }
});

// ---------------------------------------------------------------------------
// Server Proxy Routes for Listen Scrape Queue & SystemOne
// ---------------------------------------------------------------------------

app.all('/api/lq/:channel', async (req, res) => {
  res.header('Allow', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const channel = req.params.channel;
    const url = `https://i.gogingko.net/api/v1/lq/${encodeURIComponent(channel)}`;
    const headers: Record<string, string> = {};
    if (req.headers['x-gos-token']) {
      headers['x-gos-token'] = String(req.headers['x-gos-token']);
    }
    const response = await fetch(url, {
      method: 'PUT',
      headers,
    });
    const data = await response.text();
    res.status(response.status).type('application/json').send(data);
  } catch (err: any) {
    console.warn('Proxy /api/lq error:', err);
    res.status(502).json({ error: 'Failed to proxy scrape request' });
  }
});

// ---------------------------------------------------------------------------
// Server Proxy Routes for Remote Hots Cluster Computing Service
// ---------------------------------------------------------------------------

const REMOTE_HOTS_ORIGIN = 'https://tg-hots-mc.gogingko.net';
const ALLOWED_REMOTE_TIMESCALES = new Set(['today', 'yesterday', '3d', '7d', '30d']);
const ALLOWED_REMOTE_POST_SORTS = new Set(['views', 'time_desc', 'time_asc', 'sim']);
const ALLOWED_REMOTE_CHANNEL_SORTS = new Set(['impact', 'total_views', 'avg_views', 'post_count']);

async function forwardRemoteHotsRequest(
  targetUrl: string,
  method: 'GET' | 'POST',
  res: express.Response
) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 25000);
  try {
    const upstream = await fetch(targetUrl, {
      method,
      headers: {
        Accept: 'application/json',
      },
      signal: controller.signal,
    });
    const body = await upstream.text();
    res.setHeader('Cache-Control', 'no-store');
    res
      .status(upstream.status)
      .type(upstream.headers.get('content-type') || 'application/json')
      .send(body);
  } catch (err: any) {
    const isAbort = err?.name === 'AbortError';
    console.warn('Proxy /api/remote-hots error:', err?.message || err);
    res.status(isAbort ? 504 : 502).json({
      error: isAbort
        ? 'Remote hots service timed out'
        : 'Failed to reach remote hots computing service',
    });
  } finally {
    clearTimeout(timeoutId);
  }
}

app.get('/api/remote-hots/status', async (_req, res) => {
  await forwardRemoteHotsRequest(`${REMOTE_HOTS_ORIGIN}/api/status`, 'GET', res);
});

app.get('/api/remote-hots/hots/:timescale', async (req, res) => {
  const timescale = String(req.params.timescale || '').trim();
  if (!ALLOWED_REMOTE_TIMESCALES.has(timescale)) {
    return res.status(400).json({ error: `Invalid timescale: ${timescale}` });
  }

  const params = new URLSearchParams();
  if (typeof req.query.folder === 'string' && req.query.folder.trim()) {
    params.set('folder', req.query.folder.trim());
  }
  if (typeof req.query.topic_type === 'string' && req.query.topic_type.trim()) {
    params.set('topic_type', req.query.topic_type.trim());
  }
  if (typeof req.query.sentiment === 'string' && req.query.sentiment.trim()) {
    params.set('sentiment', req.query.sentiment.trim());
  }
  if (typeof req.query.q === 'string' && req.query.q.trim()) {
    params.set('q', req.query.q.trim());
  }
  if (
    typeof req.query.channel_sort === 'string' &&
    ALLOWED_REMOTE_CHANNEL_SORTS.has(req.query.channel_sort.trim())
  ) {
    params.set('channel_sort', req.query.channel_sort.trim());
  }

  const qs = params.toString();
  const targetUrl = `${REMOTE_HOTS_ORIGIN}/api/hots/${encodeURIComponent(timescale)}${qs ? `?${qs}` : ''}`;
  await forwardRemoteHotsRequest(targetUrl, 'GET', res);
});

app.get('/api/remote-hots/hots/:timescale/topics/:clusterId/posts', async (req, res) => {
  const timescale = String(req.params.timescale || '').trim();
  const clusterId = Number(req.params.clusterId);
  if (!ALLOWED_REMOTE_TIMESCALES.has(timescale)) {
    return res.status(400).json({ error: `Invalid timescale: ${timescale}` });
  }
  if (!Number.isInteger(clusterId) || clusterId < 0) {
    return res.status(400).json({ error: 'Invalid clusterId' });
  }

  const params = new URLSearchParams();
  if (req.query.run_id !== undefined && req.query.run_id !== '') {
    const parsedRunId = Number(req.query.run_id);
    if (Number.isInteger(parsedRunId) && parsedRunId > 0) {
      params.set('run_id', String(parsedRunId));
    }
  }
  if (
    typeof req.query.sort === 'string' &&
    ALLOWED_REMOTE_POST_SORTS.has(req.query.sort.trim())
  ) {
    params.set('sort', req.query.sort.trim());
  }

  const qs = params.toString();
  const targetUrl = `${REMOTE_HOTS_ORIGIN}/api/hots/${encodeURIComponent(timescale)}/topics/${clusterId}/posts${qs ? `?${qs}` : ''}`;
  await forwardRemoteHotsRequest(targetUrl, 'GET', res);
});

app.post('/api/remote-hots/control/recompute-hots', async (req, res) => {
  const params = new URLSearchParams();
  const rawTs =
    typeof req.query.timescale === 'string'
      ? req.query.timescale.trim()
      : typeof req.body?.timescale === 'string'
        ? req.body.timescale.trim()
        : '';
  if (rawTs) {
    if (!ALLOWED_REMOTE_TIMESCALES.has(rawTs)) {
      return res.status(400).json({ error: `Invalid timescale: ${rawTs}` });
    }
    params.set('timescale', rawTs);
  }
  const qs = params.toString();
  const targetUrl = `${REMOTE_HOTS_ORIGIN}/api/control/recompute-hots${qs ? `?${qs}` : ''}`;
  await forwardRemoteHotsRequest(targetUrl, 'POST', res);
});


// Endpoint to translate all non-Chinese topic titles (including English) into Chinese
// Supports both POST and GET to prevent 405 Method Not Allowed behind Cloudflare Workers / reverse proxies
app.all('/api/translate-titles', async (req, res) => {
  res.header('Allow', 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') {
    return res.sendStatus(204);
  }
  if (req.method !== 'POST' && req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    let rawTitles: any = req.body?.titles;
    let customKey: string | undefined = req.body?.apiKey;

    // Support GET query parameters fallback (e.g. ?titles=["..."])
    if (!rawTitles && req.query.titles) {
      try {
        rawTitles = typeof req.query.titles === 'string' && req.query.titles.startsWith('[')
          ? JSON.parse(req.query.titles)
          : String(req.query.titles).split(',');
      } catch {
        rawTitles = [String(req.query.titles)];
      }
    }
    if (!customKey && typeof req.query.apiKey === 'string') {
      customKey = req.query.apiKey;
    }

    const titles: string[] = Array.isArray(rawTitles)
      ? Array.from(new Set(rawTitles.map((t) => (typeof t === 'string' ? t.trim() : '')).filter(Boolean)))
      : [];
    if (titles.length === 0) {
      return res.json({ translations: {} });
    }

    const translations: Record<string, string> = {};
    const unhandled: string[] = [];

    // 1. Try Gemini first in safe batches of up to 25 titles if key available
    const ai = getGeminiClient(customKey);
    if (ai) {
      for (let i = 0; i < titles.length; i += 25) {
        const chunk = titles.slice(i, i + 25);
        try {
          const prompt = `Translate each of the following non-Chinese headlines (including English, Russian, Japanese, Korean, Arabic, European languages, etc.) into concise, natural Simplified Chinese.
Only if a headline is already primarily in Chinese, leave it empty or omit it. For English and all other non-Chinese headlines, ALWAYS provide a natural Simplified Chinese translation.
Output MUST be a strict JSON object mapping each original title to its Chinese translation:
{
  "original title": "Chinese translation"
}

Headlines:
${JSON.stringify(chunk)}`;

          const response = await ai.models.generateContent({
            model: 'gemini-3.1-flash-lite',
            contents: prompt,
            config: {
              responseMimeType: 'application/json',
            },
          });

          const raw = response.text || '{}';
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') {
            for (const [k, v] of Object.entries(parsed)) {
              if (typeof v === 'string' && v.trim()) {
                translations[k] = v.trim();
              }
            }
          }
        } catch (e) {
          console.warn('Gemini translate-titles error, using fallback:', e);
        }
      }
    }

    // 2. Fallback for any unhandled titles using Google Translate / MyMemory with max 3 concurrent requests
    for (const title of titles) {
      if (!translations[title]) {
        unhandled.push(title);
      }
    }

    if (unhandled.length > 0) {
      let cursor = 0;
      const workerCount = Math.min(3, unhandled.length);
      await Promise.all(
        Array.from({ length: workerCount }, async () => {
          while (cursor < unhandled.length) {
            const t = unhandled[cursor++];
            if (!t) break;
            try {
              const gUrl = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q=${encodeURIComponent(t)}`;
              const gRes = await fetch(gUrl);
              if (gRes.ok) {
                const data = await gRes.json();
                if (Array.isArray(data) && Array.isArray(data[0])) {
                  const translated = data[0].map((item: any) => item?.[0] || '').join('').trim();
                  if (translated && translated.toLowerCase() !== t.toLowerCase()) {
                    translations[t] = translated;
                    continue;
                  }
                }
              }
            } catch {}

            try {
              const langPair = /^[A-Za-z0-9\s.,:;!?'"()\[\]{}\-_/&%$#@+=*]+$/.test(t)
                ? 'en|zh-CN'
                : 'autodetect|zh-CN';
              const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(t)}&langpair=${encodeURIComponent(langPair)}`;
              const r = await fetch(url);
              if (r.ok) {
                const data = await r.json();
                const tr = data.responseData?.translatedText;
                if (tr && typeof tr === 'string' && tr.trim() && !tr.includes('MYMEMORY WARNING') && tr.trim().toLowerCase() !== t.toLowerCase()) {
                  translations[t] = tr.trim();
                }
              }
            } catch {}
          }
        })
      );
    }

    res.json({ translations });
  } catch (err: any) {
    console.warn('Translate titles route error:', err);
    res.status(500).json({ error: 'Failed to translate titles' });
  }
});

// ---------------------------------------------------------------------------
// Explorer Deep-Link Route: /explore/<CHANNEL_NAME> -> /?explore=<CHANNEL_NAME>
// ---------------------------------------------------------------------------

app.get(/^\/explore(?:\/(.*))?$/i, (req, res) => {
  const rawRemainder = req.path
    .replace(/^\/explore\/?/i, '')
    .replace(/\/+$/, '')
    .trim();

  if (!rawRemainder) {
    return res.redirect(302, '/');
  }

  let decoded = rawRemainder;
  try {
    decoded = decodeURIComponent(rawRemainder).trim();
  } catch {
    // keep rawRemainder as-is if malformed percent encoding
  }

  if (!decoded) {
    return res.redirect(302, '/');
  }

  const params = new URLSearchParams();
  params.set('explore', decoded);
  if (typeof req.query.b === 'string' && req.query.b.trim()) {
    params.set('b', req.query.b.trim());
  }

  return res.redirect(302, `/?${params.toString()}`);
});

// ---------------------------------------------------------------------------
// Server Bootstrap: Vite middlewares in dev, static files in production
// ---------------------------------------------------------------------------

async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    let viteMiddleware: express.RequestHandler | null = null;
    const viteReady = (async () => {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      viteMiddleware = vite.middlewares;
      return vite;
    })();
    viteReady.catch((err) => {
      console.error('Failed to initialize Vite dev middleware:', err);
    });

    app.use(async (req, res, next) => {
      try {
        if (!viteMiddleware) {
          await viteReady;
        }
        if (viteMiddleware) {
          return viteMiddleware(req, res, next);
        }
        next();
      } catch (err) {
        next(err);
      }
    });
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT} (${isProd ? 'production' : 'development'})`);
  });
}

startServer();
