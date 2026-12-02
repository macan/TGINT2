interface CloudflareFunctionContext {
  request: Request;
  env?: {
    GEMINI_API_KEY?: string;
    [key: string]: unknown;
  };
}

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, HEAD, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-gos-token',
  Allow: 'POST, HEAD, OPTIONS',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...CORS_HEADERS,
    },
  });
}

export const onRequest = async (context: CloudflareFunctionContext): Promise<Response> => {
  const { request, env } = context;
  const method = request.method.toUpperCase();

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }
  if (method === 'HEAD') {
    return new Response(null, { status: 200, headers: CORS_HEADERS });
  }
  if (method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const body: any = await request.json().catch(() => ({}));
    const rawPosts = body?.posts;
    const channelName = body?.channelName;
    const channelTitle = body?.channelTitle;
    const language = body?.language || 'en';
    const customKey: string | undefined = body?.apiKey;

    const apiKey = customKey || env?.GEMINI_API_KEY;
    if (!apiKey) {
      return jsonResponse(
        {
          error: 'Gemini API key is not configured. Provide a Gemini API key or use the local neural model.',
        },
        400
      );
    }

    if (!Array.isArray(rawPosts) || rawPosts.length === 0) {
      return jsonResponse({ error: 'No posts provided for briefing.' }, 400);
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
      return jsonResponse({ error: 'No textual content found in posts.' }, 400);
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
6. "tone": A brief 2–4 word editorial tone label.
7. Bilingual Chinese translation: Whenever "headline", "overview", or a takeaway's "point"/"topic" is NOT written in Chinese (e.g., English, Russian, Japanese, Spanish, Arabic, etc.), ALSO provide a natural, accurate Simplified Chinese translation in "headlineZh", "overviewZh", "pointZh", and "topicZh". If the primary text is already written in Chinese, set the corresponding "*Zh" field to an empty string "".`;

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent?key=${encodeURIComponent(apiKey)}`;
    const upstream = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'aistudio-build',
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: systemInstruction }],
        },
        contents: [
          {
            role: 'user',
            parts: [{ text: JSON.stringify({ channel: channelLabel, posts: inputPosts }) }],
          },
        ],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: {
              headline: { type: 'STRING' },
              headlineZh: { type: 'STRING' },
              overview: { type: 'STRING' },
              overviewZh: { type: 'STRING' },
              keyTakeaways: {
                type: 'ARRAY',
                items: {
                  type: 'OBJECT',
                  properties: {
                    point: { type: 'STRING' },
                    pointZh: { type: 'STRING' },
                    topic: { type: 'STRING' },
                    topicZh: { type: 'STRING' },
                    postIndices: {
                      type: 'ARRAY',
                      items: { type: 'INTEGER' },
                    },
                  },
                  required: ['point', 'pointZh', 'topic', 'topicZh', 'postIndices'],
                },
              },
              dominantThemes: {
                type: 'ARRAY',
                items: { type: 'STRING' },
              },
              tone: { type: 'STRING' },
            },
            required: ['headline', 'headlineZh', 'overview', 'overviewZh', 'keyTakeaways', 'dominantThemes', 'tone'],
          },
        },
      }),
    });

    const data: any = await upstream.json().catch(() => null);
    if (!upstream.ok) {
      const msg = data?.error?.message || `Gemini API error (${upstream.status})`;
      return jsonResponse({ error: msg }, upstream.status);
    }

    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    const parsed = JSON.parse(rawText);

    return jsonResponse({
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
    return jsonResponse(
      { error: error?.message || 'Failed to generate briefing with Gemini 3.1 Flash Lite' },
      500
    );
  }
};
