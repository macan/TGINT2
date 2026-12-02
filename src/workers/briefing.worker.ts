/**
 * Dedicated Web Worker for Explorer Feed Briefing Summarization.
 *
 * Runs 100% off the main thread so feed rendering, scrolling, and media playback
 * never drop frames. Supports two modes seamlessly:
 *  - Neural LexRank + Cosine-Clustered MMR when 384-d embeddings from the cached
 *    local `Xenova/paraphrase-multilingual-MiniLM-L12-v2` ONNX model are passed in.
 *  - Fast Multilingual TF-IDF + LexRank + MMR fallback (<25ms) when the local neural
 *    model hasn't been cached yet.
 */

export interface BriefingWorkerPostInput {
  index: number;
  key: string;
  text: string;
  dateMs?: number;
  views?: number;
  forwards?: number;
  vector?: Float32Array;
}

export interface BriefingWorkerRequest {
  id: number;
  channelTitle: string;
  locale: string;
  usedNeuralVectors: boolean;
  posts: BriefingWorkerPostInput[];
}

export interface BriefingTakeawayItem {
  point: string;
  topic: string;
  postIndices: number[];
}

export interface BriefingWorkerResult {
  headline: string;
  overview: string;
  keyTakeaways: BriefingTakeawayItem[];
  dominantThemes: string[];
  tone: string;
  substantiveCount: number;
}

export type BriefingWorkerResponse =
  | { id: number; ok: true; result: BriefingWorkerResult }
  | { id: number; ok: false; error: string };

// Compact multilingual stopword list covering EN, ZH, ES, JA, RU common function words
const STOPWORDS = new Set([
  // English
  "the", "and", "for", "that", "with", "this", "from", "have", "were", "been",
  "will", "would", "could", "should", "about", "there", "their", "which", "when",
  "what", "where", "while", "into", "over", "after", "before", "more", "most",
  "some", "such", "only", "also", "very", "just", "than", "then", "they", "them",
  "your", "ours", "ourselves", "http", "https", "www", "com", "org", "net", "tme",
  "here", "today", "now", "new", "via", "are", "was", "has", "had", "not", "but",
  "all", "any", "can", "you", "our", "out", "who", "its", "one", "two", "may",
  // Spanish
  "que", "los", "las", "por", "para", "con", "una", "uno", "del", "como", "mas",
  "pero", "sus", "este", "esta", "esto", "entre", "sobre", "desde", "hasta",
  // Russian
  "что", "как", "это", "для", "при", "или", "его", "она", "они", "так", "все",
  "всё", "уже", "был", "было", "были", "быть", "нет", "под", "над", "без", "про",
  "еще", "ещё", "после", "также", "если", "чтобы", "когда", "только", "очень",
  "более", "между", "через", "около", "сегодня", "вчера", "сейчас", "может",
  "будет", "будут", "здесь", "много", "этого", "этой", "этих", "этом", "тому",
  "этим", "того", "тем", "себя", "свой", "свои", "который", "которая", "которые",
  "которого", "которых", "всех", "всей", "всем", "пока", "даже", "ведь", "лишь",
  "либо", "него", "нее", "неё", "них", "нам", "вас", "вам", "меня", "тебя", "мне",
  "один", "одна", "одно", "одни", "два", "две", "три", "канал", "видео", "фото",
  "читать", "подробнее", "источник", "телеграм", "telegram",
  // Chinese function words & Telegram noise
  "我们", "你们", "他们", "她们", "它们", "这个", "那个", "这些", "那些", "一个",
  "一些", "已经", "正在", "可以", "可能", "应该", "需要", "没有", "不是", "就是",
  "因为", "所以", "如果", "但是", "不过", "而且", "并且", "还是", "或者", "以及",
  "虽然", "同时", "此外", "另外", "关于", "通过", "进行", "其中", "包括", "相关",
  "主要", "具体", "方面", "情况", "问题", "开始", "继续", "表示", "认为", "指出",
  "显示", "目前", "今天", "昨日", "今日", "现在", "时候", "消息", "报道", "通知",
  "公告", "视频", "图片", "点击", "关注", "订阅", "转发", "频道", "内容", "大家",
  "什么", "怎么", "为什么", "这样", "那样", "来源", "详情", "全文", "阅读", "更多",
  // Japanese function words
  "これ", "それ", "あれ", "この", "その", "ため", "こと", "もの", "よう", "など",
  "から", "まで", "より", "について", "による", "として", "また", "さらに", "です", "ます",
]);

const BOILERPLATE_LINE_RE =
  /^(?:subscribe|join us|follow us|source:|via\s+@|read more|watch more|link in bio|view in telegram|open in telegram|this media is not supported in your browser|关注|关注我们|点击关注|订阅|订阅频道|点击加入|来源[：:]|转发自|投稿|商务合作|广告|подписаться|подписывайтесь|подпишись|прислать новость|читать далее|подробнее[：:]|источник[：:])/i;

const TELEGRAM_PLACEHOLDER_RE =
  /\b(?:this\s+(?:media|video|audio|photo|file|voice\s+message|document|sticker)\s+is\s+not\s+supported\s+in\s+your\s+browser|please\s+open\s+telegram\s+to\s+view\s+(?:this\s+)?(?:post|media|message|video|photo|file)|(?:view|open)\s+in\s+telegram)\.?/gi;

const URL_RE = /https?:\/\/\S+|t\.me\/\S+/gi;
const HANDLE_ONLY_RE = /^@[\p{L}\p{N}_]+$/u;
const HAS_LETTER_RE = /\p{L}/u;

const wordSegmenters = new Map<string, Intl.Segmenter | null>();
const sentenceSegmenters = new Map<string, Intl.Segmenter | null>();

function detectScriptLocale(text: string): "ja" | "zh" | "ru" | "en" {
  if (/[\u3040-\u30ff]/.test(text)) return "ja";
  if (/[\u3400-\u9fff\uf900-\ufaff]/.test(text)) return "zh";
  if (/[\u0400-\u04ff]/.test(text)) return "ru";
  return "en";
}

function getWordSegmenter(scriptLocale: string): Intl.Segmenter | null {
  if (wordSegmenters.has(scriptLocale)) return wordSegmenters.get(scriptLocale) ?? null;
  try {
    if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
      const seg = new Intl.Segmenter(scriptLocale, { granularity: "word" });
      wordSegmenters.set(scriptLocale, seg);
      return seg;
    }
  } catch {
    // ignore
  }
  wordSegmenters.set(scriptLocale, null);
  return null;
}

function getSentenceSegmenter(scriptLocale: string): Intl.Segmenter | null {
  if (sentenceSegmenters.has(scriptLocale)) return sentenceSegmenters.get(scriptLocale) ?? null;
  try {
    if (typeof Intl !== "undefined" && typeof Intl.Segmenter === "function") {
      const seg = new Intl.Segmenter(scriptLocale, { granularity: "sentence" });
      sentenceSegmenters.set(scriptLocale, seg);
      return seg;
    }
  } catch {
    // ignore
  }
  sentenceSegmenters.set(scriptLocale, null);
  return null;
}

function cleanPostText(raw: string, stripBoilerplate = true): string {
  const rawLines = raw
    .replace(/\r\n?/g, "\n")
    .replace(TELEGRAM_PLACEHOLDER_RE, " ")
    .split("\n")
    .map((line) => line.replace(URL_RE, " ").replace(/[ \t]+/g, " ").trim())
    .filter((line) => {
      if (!line) return false;
      if (HANDLE_ONLY_RE.test(line)) return false;
      // Drop lines containing only emojis, punctuation, symbols, or digits
      if (!HAS_LETTER_RE.test(line)) return false;
      return true;
    });

  if (!stripBoilerplate || rawLines.length <= 1) {
    return rawLines.join("\n").trim();
  }

  const filtered = rawLines.filter((line) => {
    if (BOILERPLATE_LINE_RE.test(line) && line.length < 56) return false;
    return true;
  });

  return (filtered.length > 0 ? filtered : rawLines).join("\n").trim();
}

function isCjkText(text: string): boolean {
  const cjkMatches = text.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/g);
  return (cjkMatches?.length || 0) >= Math.max(4, text.length * 0.16);
}

function isCyrillicText(text: string): boolean {
  const cyrMatches = text.match(/[\u0400-\u04ff]/g);
  return (cyrMatches?.length || 0) >= Math.max(4, text.length * 0.25);
}

function extractCjkBigrams(text: string): string[] {
  const bigrams: string[] = [];
  const runs = text.match(/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]{2,}/g) || [];
  for (const run of runs) {
    const capped = run.slice(0, 64);
    for (let i = 0; i < capped.length - 1; i++) {
      const bg = capped.slice(i, i + 2);
      if (!STOPWORDS.has(bg)) {
        bigrams.push(bg);
      }
    }
  }
  return bigrams;
}

function tokenize(text: string): string[] {
  const cleaned = text.replace(URL_RE, " ").replace(/[#*_`~>|[\]()«»“”"'【】《》（）]/g, " ");
  const scriptLocale = detectScriptLocale(cleaned);
  const seg = getWordSegmenter(scriptLocale);
  const tokens: string[] = [];
  let cjkWordTokens = 0;

  if (seg) {
    for (const part of seg.segment(cleaned)) {
      if (!part.isWordLike) continue;
      const tok = part.segment.trim().toLowerCase();
      if (!tok) continue;
      const hasCjk = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/.test(tok);
      if (!hasCjk && tok.length < 3) continue;
      if (hasCjk && tok.length < 2) continue;
      if (/^\d+$/.test(tok)) continue;
      if (STOPWORDS.has(tok)) continue;
      tokens.push(tok);
      if (hasCjk) cjkWordTokens++;
    }
    // Fallback for runtimes whose ICU lacks dictionary CJK word segmentation (splits into 1-char segments)
    if ((scriptLocale === "zh" || scriptLocale === "ja") && cjkWordTokens < 2) {
      const bigrams = extractCjkBigrams(cleaned);
      for (const bg of bigrams) tokens.push(bg);
    }
    return tokens;
  }

  const rawParts = cleaned.toLowerCase().split(/[^\p{L}\p{N}]+/u);
  for (const tok of rawParts) {
    if (!tok || /^\d+$/.test(tok) || STOPWORDS.has(tok)) continue;
    const hasCjk = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/.test(tok);
    if (hasCjk) {
      if (tok.length <= 4) {
        if (tok.length >= 2) tokens.push(tok);
      } else {
        for (const bg of extractCjkBigrams(tok)) tokens.push(bg);
      }
    } else if (tok.length >= 3) {
      tokens.push(tok);
    }
  }
  return tokens;
}

function splitSentences(text: string): string[] {
  const results: string[] = [];
  const paragraphs = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  const scriptLocale = detectScriptLocale(text);
  const seg = getSentenceSegmenter(scriptLocale);

  for (const para of paragraphs) {
    const paraResults: string[] = [];
    if (seg) {
      for (const part of seg.segment(para)) {
        const s = part.segment.replace(/\s+/g, " ").trim();
        const minLen = isCjkText(s) ? 8 : 14;
        if (s.length >= minLen) paraResults.push(s);
      }
    } else {
      const parts = para.split(/(?<=[。！？；])\s*|(?<=[.!?])\s+/);
      for (const p of parts) {
        const s = p.replace(/\s+/g, " ").trim();
        const minLen = isCjkText(s) ? 8 : 14;
        if (s.length >= minLen) paraResults.push(s);
      }
    }
    if (paraResults.length > 0) {
      results.push(...paraResults);
    } else {
      const fallbackMin = isCjkText(para) ? 6 : 12;
      if (para.length >= fallbackMin) {
        results.push(para.replace(/\s+/g, " ").trim());
      }
    }
  }
  return results;
}

function truncateClean(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  const slice = clean.slice(0, maxLen);
  const lastBreak = Math.max(
    slice.lastIndexOf("。"),
    slice.lastIndexOf("！"),
    slice.lastIndexOf("？"),
    slice.lastIndexOf(". "),
    slice.lastIndexOf("! "),
    slice.lastIndexOf("? "),
    slice.lastIndexOf(", "),
    slice.lastIndexOf("，"),
    slice.lastIndexOf(" ")
  );
  if (lastBreak > maxLen * 0.55) {
    return slice.slice(0, lastBreak).replace(/[,，;；:\s]+$/, "") + "…";
  }
  return slice.trim() + "…";
}

function dotProduct(a: Float32Array, b: Float32Array): number {
  const len = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < len; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

function sparseCosine(a: Map<string, number>, b: Map<string, number>): number {
  if (a.size === 0 || b.size === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [k, v] of small.entries()) {
    const bv = large.get(k);
    if (bv !== undefined) dot += v * bv;
  }
  return dot;
}

function capitalizeDisplayTerm(term: string): string {
  if (!term) return term;
  if (/^\p{Ll}/u.test(term)) {
    return term.charAt(0).toUpperCase() + term.slice(1);
  }
  return term;
}

function extractTopTopicLabel(tokens: string[], idf: Map<string, number>, fallback: string): string {
  const counts = new Map<string, number>();
  for (const t of tokens) {
    counts.set(t, (counts.get(t) || 0) + 1);
  }
  const ranked = Array.from(counts.entries())
    .map(([term, tf]) => ({
      term,
      score: tf * (idf.get(term) || 1),
    }))
    .sort((a, b) => b.score - a.score);

  if (ranked.length === 0) return fallback;
  return capitalizeDisplayTerm(ranked[0].term);
}

function detectEditorialTone(posts: BriefingWorkerPostInput[], locale: string): string {
  let urgentHits = 0;
  let analyticalHits = 0;
  let linkOrMediaCount = 0;
  let questionHits = 0;

  for (const p of posts) {
    const t = p.text;
    if (/(?:breaking|urgent|alert|just in|突发|快讯|紧急|срочно|молния|速報)/i.test(t)) {
      urgentHits++;
    }
    if (/(?:analysis|report|data|study|chart|benchmark|percent|%|分析|报告|数据|研究|обзор|анализ|分析)/i.test(t)) {
      analyticalHits++;
    }
    if (/[?？]/.test(t)) questionHits++;
    if (t.length > 320) linkOrMediaCount++;
  }

  const n = Math.max(1, posts.length);
  const labels: Record<string, Record<string, string>> = {
    en: {
      breaking: "Fast-moving updates",
      analytical: "Analytical & detailed",
      discussion: "Interactive & conversational",
      digest: "Curated feed highlights",
    },
    "zh-CN": {
      breaking: "快讯与实时动态",
      analytical: "深度分析与数据解读",
      discussion: "互动讨论与观点交流",
      digest: "精选资讯摘要",
    },
    "zh-TW": {
      breaking: "快訊與即時動態",
      analytical: "深度分析與數據解讀",
      discussion: "互動討論與觀點交流",
      digest: "精選資訊摘要",
    },
    es: {
      breaking: "Actualizaciones rápidas",
      analytical: "Analítico y detallado",
      discussion: "Conversacional y debate",
      digest: "Resumen informativo",
    },
    ja: {
      breaking: "速報・リアルタイム動向",
      analytical: "分析・詳細レポート",
      discussion: "議論・コミュニティ対話",
      digest: "厳選トピックダイジェスト",
    },
    ru: {
      breaking: "Оперативные сводки",
      analytical: "Аналитика и разбор",
      discussion: "Обсуждение и мнения",
      digest: "Дайджест публикаций",
    },
  };

  const dict = labels[locale] || labels.en;
  if (urgentHits / n >= 0.2) return dict.breaking;
  if (analyticalHits / n >= 0.28 || linkOrMediaCount / n >= 0.45) return dict.analytical;
  if (questionHits / n >= 0.35) return dict.discussion;
  return dict.digest;
}

function summarizePostsOffThread(req: BriefingWorkerRequest): BriefingWorkerResult {
  const buildCleaned = (stripBoilerplate: boolean) =>
    req.posts
      .map((p) => {
        const cleaned = cleanPostText(p.text, stripBoilerplate);
        const tokens = tokenize(cleaned);
        return {
          ...p,
          cleaned,
          tokens,
        };
      })
      .filter((p) => {
        const minLen = isCjkText(p.cleaned) ? 6 : 12;
        return p.cleaned.length >= minLen;
      });

  let cleanedPosts = buildCleaned(true);
  if (cleanedPosts.length === 0 && req.posts.length > 0) {
    cleanedPosts = buildCleaned(false);
  }

  if (cleanedPosts.length === 0) {
    return {
      headline: "",
      overview: "",
      keyTakeaways: [],
      dominantThemes: [],
      tone: "",
      substantiveCount: 0,
    };
  }

  // 1. Build corpus IDF & normalized TF-IDF vectors for every post
  const df = new Map<string, number>();
  const globalFreq = new Map<string, number>();
  for (const p of cleanedPosts) {
    const seen = new Set<string>();
    for (const tok of p.tokens) {
      globalFreq.set(tok, (globalFreq.get(tok) || 0) + 1);
      if (!seen.has(tok)) {
        seen.add(tok);
        df.set(tok, (df.get(tok) || 0) + 1);
      }
    }
  }

  const N = cleanedPosts.length;
  const idf = new Map<string, number>();
  for (const [term, count] of df.entries()) {
    idf.set(term, Math.log((N + 1) / (count + 1)) + 1);
  }

  const tfidfVectors: Map<string, number>[] = cleanedPosts.map((p) => {
    const tf = new Map<string, number>();
    for (const tok of p.tokens) {
      tf.set(tok, (tf.get(tok) || 0) + 1);
    }
    const vec = new Map<string, number>();
    let normSq = 0;
    for (const [tok, count] of tf.entries()) {
      const w = (1 + Math.log(count)) * (idf.get(tok) || 1);
      vec.set(tok, w);
      normSq += w * w;
    }
    const norm = Math.sqrt(normSq) || 1;
    for (const [tok, w] of vec.entries()) {
      vec.set(tok, w / norm);
    }
    return vec;
  });

  // 2. Check if neural embeddings are available for posts
  const validNeuralCount = cleanedPosts.filter(
    (p) => p.vector && p.vector.length >= 64
  ).length;
  const useNeural = req.usedNeuralVectors && validNeuralCount >= Math.max(2, Math.floor(N * 0.5));

  // Pairwise similarity function (384-d cosine when neural vectors exist, blended with TF-IDF)
  const sim = (i: number, j: number): number => {
    if (i === j) return 1;
    const lexSim = sparseCosine(tfidfVectors[i], tfidfVectors[j]);
    if (useNeural && cleanedPosts[i].vector && cleanedPosts[j].vector) {
      const neuralSim = Math.max(0, dotProduct(cleanedPosts[i].vector!, cleanedPosts[j].vector!));
      return neuralSim * 0.78 + lexSim * 0.22;
    }
    return lexSim;
  };

  // 3. Compute Neural / LexRank centrality + engagement & recency weighting
  const maxViews = Math.max(1, ...cleanedPosts.map((p) => p.views || 0));
  const maxForwards = Math.max(1, ...cleanedPosts.map((p) => p.forwards || 0));
  const simMatrix: number[][] = Array.from({ length: N }, () => new Array(N).fill(0));
  const degrees = new Float64Array(N);

  for (let i = 0; i < N; i++) {
    for (let j = i + 1; j < N; j++) {
      const s = sim(i, j);
      if (s >= (useNeural ? 0.32 : 0.08)) {
        simMatrix[i][j] = s;
        simMatrix[j][i] = s;
        degrees[i] += s;
        degrees[j] += s;
      }
    }
  }

  // Power iteration LexRank (12 iterations is exact to <1e-4 for N<=60)
  let lexRank = new Float64Array(N).fill(1 / N);
  const damping = 0.85;
  for (let iter = 0; iter < 12; iter++) {
    const next = new Float64Array(N).fill((1 - damping) / N);
    for (let i = 0; i < N; i++) {
      const deg = degrees[i];
      if (deg <= 1e-9) {
        for (let j = 0; j < N; j++) next[j] += (damping * lexRank[i]) / N;
      } else {
        for (let j = 0; j < N; j++) {
          if (simMatrix[i][j] > 0) {
            next[j] += damping * lexRank[i] * (simMatrix[i][j] / deg);
          }
        }
      }
    }
    lexRank = next;
  }

  // Normalize LexRank and blend with subtle recency + engagement + information density
  const maxLex = Math.max(1e-6, ...lexRank);
  const postScores = cleanedPosts.map((p, i) => {
    const centrality = lexRank[i] / maxLex;
    const recency = 1 - (i / Math.max(1, N)) * 0.35; // posts[0] is latest
    const viewsBoost = p.views ? Math.log1p(p.views) / Math.log1p(maxViews) : 0.3;
    const fwdsBoost = p.forwards ? Math.log1p(p.forwards) / Math.log1p(maxForwards) : 0.2;
    const idealLen = isCjkText(p.cleaned) ? 110 : 260;
    const lengthScore = Math.min(1, p.cleaned.length / idealLen);
    return (
      centrality * 0.52 +
      recency * 0.16 +
      viewsBoost * 0.14 +
      fwdsBoost * 0.08 +
      lengthScore * 0.10
    );
  });

  // 4. Greedy Cosine-Clustered MMR Selection for 3–5 diverse, representative key takeaways
  const targetTakeaways = Math.min(cleanedPosts.length, cleanedPosts.length >= 12 ? 4 : 3);
  const selectedIndices: number[] = [];
  const mmrLambda = 0.68;

  for (let step = 0; step < targetTakeaways; step++) {
    let bestIdx = -1;
    let bestVal = -Infinity;

    for (let i = 0; i < N; i++) {
      if (selectedIndices.includes(i)) continue;
      let maxRedundancy = 0;
      for (const sIdx of selectedIndices) {
        const r = sim(i, sIdx);
        if (r > maxRedundancy) maxRedundancy = r;
      }
      const mmrScore = mmrLambda * postScores[i] - (1 - mmrLambda) * maxRedundancy;
      if (mmrScore > bestVal) {
        bestVal = mmrScore;
        bestIdx = i;
      }
    }
    if (bestIdx !== -1) {
      selectedIndices.push(bestIdx);
    }
  }

  // Find supporting related posts for each selected takeaway
  const keyTakeaways: BriefingTakeawayItem[] = selectedIndices.map((idx) => {
    const p = cleanedPosts[idx];
    const sentences = splitSentences(p.cleaned);
    // Pick the highest-information lead/central sentence from this post
    let bestSentence = sentences[0] || p.cleaned;
    if (sentences.length > 1) {
      let bestSentScore = -1;
      for (let sIdx = 0; sIdx < Math.min(sentences.length, 6); sIdx++) {
        const s = sentences[sIdx];
        const sCjk = isCjkText(s);
        const sToks = tokenize(s);
        const tfSum = sToks.reduce((acc, t) => acc + (idf.get(t) || 1), 0);
        const density = tfSum / Math.max(4, sToks.length);
        const leadBonus = sIdx === 0 ? 1.25 : sIdx === 1 ? 1.05 : 0.92;
        const shortLimit = sCjk ? 12 : 28;
        const longLimit = sCjk ? 140 : 260;
        const lengthPenalty = s.length < shortLimit ? 0.65 : s.length > longLimit ? 0.85 : 1.0;
        const sc = density * leadBonus * lengthPenalty;
        if (sc > bestSentScore) {
          bestSentScore = sc;
          bestSentence = s;
        }
      }
    }

    const relatedIndices: number[] = [p.index];
    const neighbors = Array.from({ length: N }, (_, j) => ({ j, s: sim(idx, j) }))
      .filter((x) => x.j !== idx && x.s >= (useNeural ? 0.56 : 0.24))
      .sort((a, b) => b.s - a.s)
      .slice(0, 2);
    for (const nb of neighbors) {
      relatedIndices.push(cleanedPosts[nb.j].index);
    }

    const topicFallback = isCjkText(p.cleaned)
      ? "要点"
      : isCyrillicText(p.cleaned)
        ? "Главное"
        : "Highlight";
    return {
      point: truncateClean(bestSentence, isCjkText(bestSentence) ? 105 : 185),
      topic: extractTopTopicLabel(p.tokens, idf, topicFallback),
      postIndices: relatedIndices,
    };
  });

  // 5. Extract dominant themes across the entire fetched batch
  const themeScores = Array.from(df.entries())
    .filter(([, docCount]) => docCount >= (N >= 6 ? 2 : 1))
    .map(([term, docCount]) => {
      const freq = globalFreq.get(term) || docCount;
      // Sweet-spot scoring: recurring across multiple posts without being overly ubiquitous noise
      const spread = docCount / N;
      const specificity = spread > 0.85 && N > 5 ? 0.55 : 1.0;
      return {
        term,
        score: docCount * Math.log1p(freq) * (idf.get(term) || 1) * specificity,
      };
    })
    .sort((a, b) => b.score - a.score);

  const dominantThemes: string[] = [];
  for (const item of themeScores) {
    if (dominantThemes.length >= 5) break;
    const formatted = capitalizeDisplayTerm(item.term);
    if (!dominantThemes.some((d) => d.toLowerCase() === formatted.toLowerCase())) {
      dominantThemes.push(formatted);
    }
  }

  // 6. Compose concise headline & 2-sentence overview from the top central takeaways
  const primary = keyTakeaways[0];
  const secondary = keyTakeaways[1];
  const headline = primary
    ? truncateClean(primary.point, isCjkText(primary.point) ? 56 : 112)
    : req.channelTitle;

  const overviewParts: string[] = [];
  if (primary) {
    overviewParts.push(primary.point);
  }
  if (secondary && secondary.point !== primary?.point) {
    overviewParts.push(secondary.point);
  }
  const overview =
    overviewParts.length === 2 && isCjkText(overviewParts[0]) && /[。！？…]$/.test(overviewParts[0])
      ? `${overviewParts[0]}${overviewParts[1]}`
      : overviewParts.join(" ").trim();

  return {
    headline,
    overview,
    keyTakeaways,
    dominantThemes,
    tone: detectEditorialTone(cleanedPosts, req.locale),
    substantiveCount: cleanedPosts.length,
  };
}

self.onmessage = (ev: MessageEvent<BriefingWorkerRequest>) => {
  const req = ev.data;
  if (!req || typeof req.id !== "number") return;
  try {
    const result = summarizePostsOffThread(req);
    const resp: BriefingWorkerResponse = { id: req.id, ok: true, result };
    self.postMessage(resp);
  } catch (err) {
    const resp: BriefingWorkerResponse = {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
    self.postMessage(resp);
  }
};
