/**
 * Explorer Named Entity Recognition (NER) & Timestamped Relation Extraction
 *
 * Defines 10 NER classes and 10 relation classes, persistent IndexedDB caching
 * keyed by (channel, postKey, extractorVersion), batch orchestration with
 * server-side Gemini structured extraction + multilingual local NLP fallback,
 * canonical entity merging, and safe HTML quote/entity highlighting.
 */

import { probeApiBackend } from "./apiCapabilities";
import {
  inferEntitiesWithMlWorker,
  type WorkerMlModelFlavor,
  type WorkerMlSpan,
} from "./nerMlClient";
import { EXPLORER_NER_ML_CJK_VERSION } from "./nerCjkUtils";
import {
  buildCjkWordBoundaryIndex,
  isAlignedToCjkWordBoundaries,
  stripCjkLeadNoiseExtended,
  validateAndCleanCjkEntitySpan,
} from "./nerCjkSanitizer";
import {
  isPlausibleLatinPersonName,
  validateLatinEntitySpan,
} from "./nerLatinSanitizer";

export type NerClassId =
  | "person"
  | "organization"
  | "nation"
  | "job_position"
  | "location"
  | "address"
  | "event"
  | "platform"
  | "asset_law"
  | "financial_metric";

export type RelationClassId =
  | "holds_role"
  | "affiliated_with"
  | "located_at"
  | "participated_in"
  | "targets_or_acts_on"
  | "issued_or_authored"
  | "cooperated_with"
  | "opposed_to"
  | "transferred_or_funded"
  | "operated_by";

export interface NerClassMeta {
  id: NerClassId;
  shortCode: string;
  accentHex: string;
  textClass: string;
  activeTabClass: string;
  dotClass: string;
}

export interface RelationClassMeta {
  id: RelationClassId;
  accentHex: string;
  textClass: string;
  directed: boolean;
}

export const NER_CLASSES: NerClassMeta[] = [
  {
    id: "person",
    shortCode: "PER",
    accentHex: "#0f766e",
    textClass: "text-teal-700 dark:text-teal-300",
    activeTabClass: "bg-teal-600 text-white",
    dotClass: "bg-teal-600",
  },
  {
    id: "organization",
    shortCode: "ORG",
    accentHex: "#2563eb",
    textClass: "text-blue-700 dark:text-blue-300",
    activeTabClass: "bg-blue-600 text-white",
    dotClass: "bg-blue-600",
  },
  {
    id: "nation",
    shortCode: "NAT",
    accentHex: "#4f46e5",
    textClass: "text-indigo-700 dark:text-indigo-300",
    activeTabClass: "bg-indigo-600 text-white",
    dotClass: "bg-indigo-600",
  },
  {
    id: "job_position",
    shortCode: "ROLE",
    accentHex: "#7c3aed",
    textClass: "text-violet-700 dark:text-violet-300",
    activeTabClass: "bg-violet-600 text-white",
    dotClass: "bg-violet-600",
  },
  {
    id: "location",
    shortCode: "LOC",
    accentHex: "#0284c7",
    textClass: "text-sky-700 dark:text-sky-300",
    activeTabClass: "bg-sky-600 text-white",
    dotClass: "bg-sky-600",
  },
  {
    id: "address",
    shortCode: "ADDR",
    accentHex: "#0d9488",
    textClass: "text-emerald-700 dark:text-emerald-300",
    activeTabClass: "bg-emerald-600 text-white",
    dotClass: "bg-emerald-600",
  },
  {
    id: "event",
    shortCode: "EVT",
    accentHex: "#d97706",
    textClass: "text-amber-700 dark:text-amber-300",
    activeTabClass: "bg-amber-600 text-white",
    dotClass: "bg-amber-600",
  },
  {
    id: "platform",
    shortCode: "PLT",
    accentHex: "#0891b2",
    textClass: "text-cyan-700 dark:text-cyan-300",
    activeTabClass: "bg-cyan-600 text-white",
    dotClass: "bg-cyan-600",
  },
  {
    id: "asset_law",
    shortCode: "LAW",
    accentHex: "#9333ea",
    textClass: "text-purple-700 dark:text-purple-300",
    activeTabClass: "bg-purple-600 text-white",
    dotClass: "bg-purple-600",
  },
  {
    id: "financial_metric",
    shortCode: "MET",
    accentHex: "#be123c",
    textClass: "text-rose-700 dark:text-rose-300",
    activeTabClass: "bg-rose-600 text-white",
    dotClass: "bg-rose-600",
  },
];

export const RELATION_CLASSES: RelationClassMeta[] = [
  { id: "holds_role", accentHex: "#7c3aed", textClass: "text-violet-700 dark:text-violet-300", directed: true },
  { id: "affiliated_with", accentHex: "#2563eb", textClass: "text-blue-700 dark:text-blue-300", directed: true },
  { id: "located_at", accentHex: "#0284c7", textClass: "text-sky-700 dark:text-sky-300", directed: true },
  { id: "participated_in", accentHex: "#d97706", textClass: "text-amber-700 dark:text-amber-300", directed: true },
  { id: "targets_or_acts_on", accentHex: "#dc2626", textClass: "text-red-700 dark:text-red-300", directed: true },
  { id: "issued_or_authored", accentHex: "#0d9488", textClass: "text-teal-700 dark:text-teal-300", directed: true },
  { id: "cooperated_with", accentHex: "#16a34a", textClass: "text-emerald-700 dark:text-emerald-300", directed: false },
  { id: "opposed_to", accentHex: "#e11d48", textClass: "text-rose-700 dark:text-rose-300", directed: false },
  { id: "transferred_or_funded", accentHex: "#9333ea", textClass: "text-purple-700 dark:text-purple-300", directed: true },
  { id: "operated_by", accentHex: "#0891b2", textClass: "text-cyan-700 dark:text-cyan-300", directed: true },
];

export const NER_CLASS_MAP = new Map<NerClassId, NerClassMeta>(
  NER_CLASSES.map((c) => [c.id, c])
);

export const RELATION_CLASS_MAP = new Map<RelationClassId, RelationClassMeta>(
  RELATION_CLASSES.map((r) => [r.id, r])
);

export const EXPLORER_NER_EXTRACTOR_VERSION = 4;
export const EXPLORER_NER_LOCAL_VERSION = 4;
export { EXPLORER_NER_ML_CJK_VERSION };

export function isRecordUpgradeableToCurrentMl(
  rec: PostNerExtractionRecord | null | undefined,
  channelId: string,
  postText?: string
): boolean {
  void postText;
  if (!rec || rec.channelId !== channelId || rec.engine !== "local" || rec.manualEdited) {
    return false;
  }
  if (rec.localTier !== "ml") return true;
  if ((rec.mlPipelineVersion || 2) < EXPLORER_NER_ML_CJK_VERSION) {
    return true;
  }
  return false;
}

export function isNerRecordCurrent(
  rec: PostNerExtractionRecord | null | undefined,
  channelId: string,
  preferLocalMl = false,
  postText?: string
): boolean {
  void postText;
  if (!rec || rec.channelId !== channelId) return false;
  if (rec.manualEdited) return true;
  if (rec.engine === "gemini") {
    return rec.extractorVersion >= 1;
  }
  if (rec.extractorVersion < EXPLORER_NER_LOCAL_VERSION) return false;
  if (preferLocalMl) {
    if (rec.localTier !== "ml") return false;
    if ((rec.mlPipelineVersion || 2) < EXPLORER_NER_ML_CJK_VERSION) {
      return false;
    }
  }
  return true;
}

export interface ExtractedPostEntity {
  name: string;
  canonical: string;
  nerClass: NerClassId;
  quote: string;
  aliases?: string[];
}

export interface ExtractedPostRelation {
  subject: string;
  subjectClass: NerClassId;
  relationClass: RelationClassId;
  object: string;
  objectClass: NerClassId;
  quote: string;
  confidence: number;
}

export interface PostNerExtractionRecord {
  id: string; // `${normalizedChannel}::${postKey}`
  channelId: string;
  postKey: string;
  timestampMs: number;
  extractorVersion: number;
  engine: "gemini" | "local";
  localTier?: "rules" | "ml";
  mlProvider?: "webgpu" | "wasm";
  mlModel?: WorkerMlModelFlavor;
  mlPipelineVersion?: number;
  manualEdited?: boolean;
  manualEditedAt?: number;
  entities: ExtractedPostEntity[];
  relations: ExtractedPostRelation[];
  updatedAt: number;
}

export interface EntityEngineSource {
  key: string;
  engine: "gemini" | "local" | "manual";
  localTier?: "rules" | "ml";
  mlModel?: WorkerMlModelFlavor;
  mlProvider?: "webgpu" | "wasm";
}

export interface AggregatedNerEntity {
  id: string;
  canonicalName: string;
  nerClass: NerClassId;
  aliases: string[];
  mentionCount: number;
  firstSeenMs: number;
  lastSeenMs: number;
  postKeys: string[];
  sampleQuotes: Array<{ postKey: string; timestampMs: number; quote: string }>;
  cooccurringIds: string[];
  engines: EntityEngineSource[];
}

export interface RelationOccurrence {
  postKey: string;
  timestampMs: number;
  evidenceQuote: string;
  confidence: number;
  engine: "gemini" | "local";
}

export interface AggregatedNerRelation {
  id: string;
  subjectId: string;
  subjectName: string;
  subjectClass: NerClassId;
  relationClass: RelationClassId;
  objectId: string;
  objectName: string;
  objectClass: NerClassId;
  occurrences: RelationOccurrence[];
  earliestTimestampMs: number;
  latestTimestampMs: number;
  postKeys: string[];
}

export interface AggregatedNerIndex {
  entities: AggregatedNerEntity[];
  relations: AggregatedNerRelation[];
  entityById: Map<string, AggregatedNerEntity>;
  relationById: Map<string, AggregatedNerRelation>;
  classCounts: Record<NerClassId, number>;
  relationClassCounts: Record<RelationClassId, number>;
  totalMentions: number;
  postsAnalyzed: number;
  enginesUsed: Set<"gemini" | "local">;
  localTiersUsed: Set<"rules" | "ml">;
}

export interface ActiveNerFeedFilter {
  type: "entity" | "relation";
  id: string;
  label: string;
  sublabel?: string;
  postKeys: string[];
  quotes: Array<{ postKey: string; timestampMs: number; quote: string }>;
  surfaceTerms: string[];
}

export interface NerBatchProgress {
  done: number;
  total: number;
  cachedSkipped: number;
  engine: "gemini" | "local" | "mixed" | null;
  localTier?: "rules" | "ml" | null;
  failedBatches: number;
  lastError: string | null;
}

export interface NerBackgroundUpgradeState {
  status: "running" | "completed";
  done: number;
  total: number;
  provider: "webgpu" | "wasm";
}

// ---------------------------------------------------------------------------
// Normalization & Utility Helpers
// ---------------------------------------------------------------------------

export function normalizeNerChannelKey(channel: string): string {
  if (!channel) return "";
  return String(channel)
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\/(?:t\.me|telegram\.me)\//i, "")
    .replace(/^@/, "");
}

export function extractExplorerPostTimestampMs(post: any): number {
  const raw =
    post?.data?.date ??
    post?.date ??
    post?.data?.created_at ??
    post?.created_at ??
    post?.data?.timestamp ??
    post?.timestamp;
  if (raw == null) return 0;
  if (typeof raw === "number") {
    return raw < 10_000_000_000 ? raw * 1000 : raw;
  }
  const num = Number(raw);
  if (!Number.isNaN(num) && num > 0) {
    return num < 10_000_000_000 ? num * 1000 : num;
  }
  const parsed = Date.parse(String(raw));
  return Number.isNaN(parsed) ? 0 : parsed;
}

export function stripHtmlToPlainText(htmlOrText: string): string {
  if (!htmlOrText) return "";
  return String(htmlOrText)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function extractPostPlainText(post: any): string {
  const parts: string[] = [];
  const rawMain = post?.data?.content || post?.data?.rawcontent || "";
  const cleanMain = stripHtmlToPlainText(rawMain);
  if (cleanMain) parts.push(cleanMain);

  if (post?.data?.linkPreview?.title) {
    parts.push(String(post.data.linkPreview.title).trim());
  }
  if (post?.data?.linkPreview?.description) {
    parts.push(String(post.data.linkPreview.description).trim());
  }
  if (post?.data?.forward_url) {
    parts.push(`Forwarded from ${String(post.data.forward_url).trim()}`);
  }
  if (Array.isArray(post?.data?.reply) && post.data.reply[1]) {
    parts.push(stripHtmlToPlainText(String(post.data.reply[1])).slice(0, 280));
  }
  if (post?.data?.contact && typeof post.data.contact === "object") {
    const c = post.data.contact;
    const full = [c.first_name, c.last_name].filter(Boolean).join(" ").trim();
    if (full) parts.push(`Contact: ${full}`);
  }
  return parts.join("\n").trim();
}

const VALID_NER_SET = new Set<string>(NER_CLASSES.map((c) => c.id));
const VALID_REL_SET = new Set<string>(RELATION_CLASSES.map((r) => r.id));

export function coerceNerClass(val: string | undefined): NerClassId {
  const v = String(val || "").trim().toLowerCase();
  if (VALID_NER_SET.has(v)) return v as NerClassId;
  if (v.includes("person") || v.includes("human") || v.includes("people")) return "person";
  if (v.includes("org") || v.includes("company") || v.includes("agency")) return "organization";
  if (v.includes("nation") || v.includes("country") || v.includes("state") || v.includes("polity")) return "nation";
  if (v.includes("job") || v.includes("role") || v.includes("title") || v.includes("position")) return "job_position";
  if (v.includes("addr") || v.includes("facility") || v.includes("street") || v.includes("building")) return "address";
  if (v.includes("loc") || v.includes("city") || v.includes("place") || v.includes("region")) return "location";
  if (v.includes("event") || v.includes("incident") || v.includes("summit")) return "event";
  if (v.includes("plat") || v.includes("handle") || v.includes("channel") || v.includes("domain")) return "platform";
  if (v.includes("law") || v.includes("asset") || v.includes("product") || v.includes("treaty")) return "asset_law";
  if (v.includes("fin") || v.includes("metric") || v.includes("money") || v.includes("number")) return "financial_metric";
  return "organization";
}

export function coerceRelationClass(val: string | undefined): RelationClassId {
  const v = String(val || "").trim().toLowerCase();
  if (VALID_REL_SET.has(v)) return v as RelationClassId;
  if (v.includes("role") || v.includes("position") || v.includes("title")) return "holds_role";
  if (v.includes("affil") || v.includes("member") || v.includes("work")) return "affiliated_with";
  if (v.includes("loc") || v.includes("based") || v.includes("visit") || v.includes("reside")) return "located_at";
  if (v.includes("partic") || v.includes("attend")) return "participated_in";
  if (v.includes("target") || v.includes("attack") || v.includes("act")) return "targets_or_acts_on";
  if (v.includes("issu") || v.includes("author") || v.includes("sign") || v.includes("pass")) return "issued_or_authored";
  if (v.includes("coop") || v.includes("all") || v.includes("partner") || v.includes("meet")) return "cooperated_with";
  if (v.includes("oppos") || v.includes("critic") || v.includes("sanction") || v.includes("sued")) return "opposed_to";
  if (v.includes("fund") || v.includes("transfer") || v.includes("invest") || v.includes("pay")) return "transferred_or_funded";
  if (v.includes("operat") || v.includes("own") || v.includes("run")) return "operated_by";
  return "affiliated_with";
}

export function normalizeEntityKey(nerClass: NerClassId, canonical: string): string {
  const cleaned = canonical
    .trim()
    .toLowerCase()
    .replace(/^@/, "")
    .replace(/[.,;:!?'"()[\]{}]/g, "")
    .replace(/\s+/g, " ");
  return `${nerClass}::${cleaned}`;
}

export function buildNerRelationKey(
  subjectId: string,
  relationClass: RelationClassId,
  objectId: string
): string {
  const relMeta = RELATION_CLASS_MAP.get(relationClass);
  const isDirected = relMeta?.directed !== false;
  return isDirected
    ? `${subjectId}=>${relationClass}=>${objectId}`
    : [subjectId, objectId].sort().join(`<=${relationClass}=>`);
}

export function formatNerTimestamp(ms: number): string {
  if (!ms || ms <= 0) return "—";
  try {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "—";
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    return `${y}-${m}-${day} ${hh}:${mm}`;
  } catch {
    return "—";
  }
}

export function formatNerDateDay(ms: number): string {
  if (!ms || ms <= 0) return "Undated";
  try {
    const d = new Date(ms);
    if (Number.isNaN(d.getTime())) return "Undated";
    return d.toISOString().slice(0, 10);
  } catch {
    return "Undated";
  }
}

// ---------------------------------------------------------------------------
// IndexedDB Persistence Layer (GingkoExplorerNerDB)
// ---------------------------------------------------------------------------

const NER_DB_NAME = "GingkoExplorerNerDB";
const NER_DB_VERSION = 2;
const NER_STORE_NAME = "post_extractions";
const NER_MERGE_RULES_STORE = "entity_merge_rules";

export interface ChannelEntityMergeRule {
  id: string; // `${channelId}::${sourceEntityId}`
  channelId: string;
  sourceEntityId: string;
  targetEntityId: string;
  targetCanonicalName: string;
  targetNerClass: NerClassId;
  preserveAliases: boolean;
  updatedAt: number;
}

let nerDbPromise: Promise<IDBDatabase> | null = null;

function openNerDatabase(): Promise<IDBDatabase> {
  if (nerDbPromise) return nerDbPromise;
  nerDbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      reject(new Error("IndexedDB unavailable"));
      return;
    }
    const req = indexedDB.open(NER_DB_NAME, NER_DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(NER_STORE_NAME)) {
        const store = db.createObjectStore(NER_STORE_NAME, { keyPath: "id" });
        store.createIndex("channelId", "channelId", { unique: false });
      }
      if (!db.objectStoreNames.contains(NER_MERGE_RULES_STORE)) {
        const mergeStore = db.createObjectStore(NER_MERGE_RULES_STORE, { keyPath: "id" });
        mergeStore.createIndex("channelId", "channelId", { unique: false });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onclose = () => {
        nerDbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      nerDbPromise = null;
      reject(req.error || new Error("Failed to open NER IndexedDB"));
    };
  });
  return nerDbPromise;
}

export async function loadChannelNerExtractions(
  channel: string
): Promise<PostNerExtractionRecord[]> {
  const channelId = normalizeNerChannelKey(channel);
  if (!channelId) return [];
  try {
    const db = await openNerDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(NER_STORE_NAME, "readonly");
      const store = tx.objectStore(NER_STORE_NAME);
      const index = store.index("channelId");
      const req = index.getAll(IDBKeyRange.only(channelId));
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn("loadChannelNerExtractions error:", err);
    return [];
  }
}

export async function saveChannelNerExtractions(
  records: PostNerExtractionRecord[]
): Promise<void> {
  if (!records.length) return;
  try {
    const db = await openNerDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(NER_STORE_NAME, "readwrite");
      const store = tx.objectStore(NER_STORE_NAME);
      for (const rec of records) {
        store.put(rec);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("saveChannelNerExtractions error:", err);
  }
}

export async function clearChannelNerExtractions(channel: string): Promise<void> {
  const channelId = normalizeNerChannelKey(channel);
  if (!channelId) return;
  try {
    const db = await openNerDatabase();
    const storeNames = db.objectStoreNames.contains(NER_MERGE_RULES_STORE)
      ? [NER_STORE_NAME, NER_MERGE_RULES_STORE]
      : [NER_STORE_NAME];
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(storeNames, "readwrite");
      for (const sName of storeNames) {
        const store = tx.objectStore(sName);
        const index = store.index("channelId");
        const req = index.getAllKeys(IDBKeyRange.only(channelId));
        req.onsuccess = () => {
          const keys = Array.isArray(req.result) ? req.result : [];
          for (const k of keys) {
            store.delete(k);
          }
        };
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("clearChannelNerExtractions error:", err);
  }
}

export async function loadChannelMergeRules(
  channel: string
): Promise<ChannelEntityMergeRule[]> {
  const channelId = normalizeNerChannelKey(channel);
  if (!channelId) return [];
  try {
    const db = await openNerDatabase();
    if (!db.objectStoreNames.contains(NER_MERGE_RULES_STORE)) return [];
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(NER_MERGE_RULES_STORE, "readonly");
      const store = tx.objectStore(NER_MERGE_RULES_STORE);
      const index = store.index("channelId");
      const req = index.getAll(IDBKeyRange.only(channelId));
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? req.result : [];
        resolve(rows);
      };
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn("loadChannelMergeRules error:", err);
    return [];
  }
}

export async function saveChannelMergeRules(
  rulesToPut: ChannelEntityMergeRule[],
  ruleIdsToDelete: string[] = []
): Promise<void> {
  if (!rulesToPut.length && !ruleIdsToDelete.length) return;
  try {
    const db = await openNerDatabase();
    if (!db.objectStoreNames.contains(NER_MERGE_RULES_STORE)) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(NER_MERGE_RULES_STORE, "readwrite");
      const store = tx.objectStore(NER_MERGE_RULES_STORE);
      for (const id of ruleIdsToDelete) {
        store.delete(id);
      }
      for (const rule of rulesToPut) {
        store.put(rule);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } catch (err) {
    console.warn("saveChannelMergeRules error:", err);
  }
}

// ---------------------------------------------------------------------------
// Deterministic Multilingual Local NER & Relation Extractor (Zero-Key Fallback)
// ---------------------------------------------------------------------------

const NATION_ENTRIES: Array<{ canonical: string; patterns: string[] }> = [
  { canonical: "United States", patterns: ["United States", "U.S.A.", "USA", "U.S.", "America", "美國", "美国", "美方", "美利堅", "США", "Соединённые Штаты", "Америка"] },
  { canonical: "China", patterns: ["China", "PRC", "Mainland China", "中國", "中国", "中方", "中國大陸", "內地", "内地", "Китай", "КНР"] },
  { canonical: "United Kingdom", patterns: ["United Kingdom", "Britain", "Great Britain", "UK", "U.K.", "英國", "英国", "英方", "大不列顛", "Великобритания"] },
  { canonical: "Ukraine", patterns: ["Ukraine", "烏克蘭", "乌克兰", "烏方", "乌方", "Украина"] },
  { canonical: "Russia", patterns: ["Russia", "Russian Federation", "俄羅斯", "俄罗斯", "俄國", "俄方", "Россия", "РФ"] },
  { canonical: "Taiwan", patterns: ["Taiwan", "ROC", "台灣", "臺灣", "台方", "中華民國", "中华民国", "Тайвань"] },
  { canonical: "Japan", patterns: ["Japan", "日本", "日方", "Япония"] },
  { canonical: "South Korea", patterns: ["South Korea", "Republic of Korea", "ROK", "韓國", "韩国", "南韓", "南韩", "韓方", "Южная Корея"] },
  { canonical: "North Korea", patterns: ["North Korea", "DPRK", "朝鮮", "北韓", "北韩", "朝鲜", "КНДР"] },
  { canonical: "European Union", patterns: ["European Union", "EU", "歐盟", "欧盟", "歐洲聯盟", "Евросоюз", "ЕС"] },
  { canonical: "Germany", patterns: ["Germany", "德國", "德国", "德方", "Германия", "ФРГ"] },
  { canonical: "France", patterns: ["France", "法國", "法国", "法方", "Франция"] },
  { canonical: "Israel", patterns: ["Israel", "以色列", "以方", "Израиль"] },
  { canonical: "Palestine", patterns: ["Palestine", "巴勒斯坦", "巴方", "Палестина"] },
  { canonical: "Iran", patterns: ["Iran", "伊朗", "伊方", "Иран"] },
  { canonical: "India", patterns: ["India", "印度", "印方", "Индия"] },
  { canonical: "Canada", patterns: ["Canada", "加拿大", "加方", "Канада"] },
  { canonical: "Australia", patterns: ["Australia", "澳洲", "澳大利亞", "澳大利亚", "澳方", "Австралия"] },
  { canonical: "Philippines", patterns: ["Philippines", "菲律賓", "菲律宾", "菲方", "Филиппины"] },
  { canonical: "Singapore", patterns: ["Singapore", "新加坡", "星洲", "Сингапур"] },
  { canonical: "Vietnam", patterns: ["Vietnam", "Viet Nam", "越南", "越方", "Вьетнам"] },
  { canonical: "Poland", patterns: ["Poland", "波蘭", "波兰", "Польша"] },
  { canonical: "Turkey", patterns: ["Turkey", "Türkiye", "土耳其", "Турция"] },
  { canonical: "Syria", patterns: ["Syria", "敘利亞", "叙利亚", "Сирия"] },
  { canonical: "Brazil", patterns: ["Brazil", "巴西", "Бразилия"] },
  { canonical: "Mexico", patterns: ["Mexico", "墨西哥", "Мексика"] },
  { canonical: "Italy", patterns: ["Italy", "意大利", "義大利", "Италия"] },
  { canonical: "Spain", patterns: ["Spain", "西班牙", "Испания"] },
  { canonical: "Netherlands", patterns: ["Netherlands", "Holland", "荷蘭", "荷兰", "Нидерланды"] },
  { canonical: "Switzerland", patterns: ["Switzerland", "瑞士", "Швейцария"] },
  { canonical: "Saudi Arabia", patterns: ["Saudi Arabia", "沙地阿拉伯", "沙特阿拉伯", "沙烏地阿拉伯", "Саудовская Аравия"] },
  { canonical: "United Arab Emirates", patterns: ["United Arab Emirates", "UAE", "阿聯酋", "阿联酋", "ОАЭ"] },
  { canonical: "Egypt", patterns: ["Egypt", "埃及", "Египет"] },
  { canonical: "Lebanon", patterns: ["Lebanon", "黎巴嫩", "Ливан"] },
  { canonical: "Yemen", patterns: ["Yemen", "也門", "葉門", "Йемен"] },
  { canonical: "Belarus", patterns: ["Belarus", "白俄羅斯", "白俄罗斯", "Беларусь"] },
  { canonical: "Sweden", patterns: ["Sweden", "瑞典", "Швеция"] },
  { canonical: "Finland", patterns: ["Finland", "芬蘭", "芬兰", "Финляндия"] },
  { canonical: "Norway", patterns: ["Norway", "挪威", "Норвегия"] },
  { canonical: "Indonesia", patterns: ["Indonesia", "印尼", "印度尼西亞", "Индонезия"] },
  { canonical: "Malaysia", patterns: ["Malaysia", "馬來西亞", "马来西亚", "大馬", "Малайзия"] },
  { canonical: "Thailand", patterns: ["Thailand", "泰國", "泰国", "Таиланд"] },
  { canonical: "Myanmar", patterns: ["Myanmar", "Burma", "緬甸", "缅甸", "Мьянма"] },
];

const LOCATION_ENTRIES: Array<{ canonical: string; patterns: string[] }> = [
  { canonical: "Washington, D.C.", patterns: ["Washington, D.C.", "Washington DC", "Washington", "華盛頓", "华盛顿", "華府", "Вашингтон"] },
  { canonical: "London", patterns: ["London", "倫敦", "伦敦", "Лондон"] },
  { canonical: "Beijing", patterns: ["Beijing", "北京", "Пекин"] },
  { canonical: "Shanghai", patterns: ["Shanghai", "上海", "Шанхай"] },
  { canonical: "Guangzhou", patterns: ["Guangzhou", "Canton", "廣州", "广州"] },
  { canonical: "Shenzhen", patterns: ["Shenzhen", "深圳"] },
  { canonical: "Hong Kong", patterns: ["Hong Kong", "HK", "香港", "本港", "Гонконг"] },
  { canonical: "Macau", patterns: ["Macau", "Macao", "澳門", "澳门"] },
  { canonical: "Taipei", patterns: ["Taipei", "台北", "臺北", "Тайбэй"] },
  { canonical: "Kaohsiung", patterns: ["Kaohsiung", "高雄"] },
  { canonical: "Tokyo", patterns: ["Tokyo", "東京", "东京", "Токио"] },
  { canonical: "Seoul", patterns: ["Seoul", "首爾", "首尔", "Сеул"] },
  { canonical: "Kyiv", patterns: ["Kyiv", "Kiev", "基輔", "基辅", "Киев"] },
  { canonical: "Moscow", patterns: ["Moscow", "莫斯科", "Москва"] },
  { canonical: "Brussels", patterns: ["Brussels", "布魯塞爾", "布鲁塞尔", "Брюссель"] },
  { canonical: "New York", patterns: ["New York", "NYC", "紐約", "纽约", "Нью-Йорк"] },
  { canonical: "Los Angeles", patterns: ["Los Angeles", "洛杉磯", "洛杉矶"] },
  { canonical: "San Francisco", patterns: ["San Francisco", "舊金山", "圣弗朗西斯科", "三藩市"] },
  { canonical: "Silicon Valley", patterns: ["Silicon Valley", "矽谷", "硅谷"] },
  { canonical: "Paris", patterns: ["Paris", "巴黎", "Париж"] },
  { canonical: "Berlin", patterns: ["Berlin", "柏林", "Берлин"] },
  { canonical: "Jerusalem", patterns: ["Jerusalem", "耶路撒冷", "Иерусалим"] },
  { canonical: "Tel Aviv", patterns: ["Tel Aviv", "特拉維夫", "特拉维夫", "Тель-Авив"] },
  { canonical: "Gaza", patterns: ["Gaza", "Gaza Strip", "加薩", "加沙", "加沙地帶", "Газа"] },
  { canonical: "Rafah", patterns: ["Rafah", "拉法"] },
  { canonical: "Beirut", patterns: ["Beirut", "貝魯特", "Бейрут"] },
  { canonical: "Tehran", patterns: ["Tehran", "德黑蘭", "德黑兰", "Тегеран"] },
  { canonical: "Geneva", patterns: ["Geneva", "日內瓦", "日内瓦", "Женева"] },
  { canonical: "Munich", patterns: ["Munich", "慕尼黑", "Мюнхен"] },
  { canonical: "Crimea", patterns: ["Crimea", "克里米亞", "克里米亚", "Крым"] },
  { canonical: "Donbas", patterns: ["Donbas", "Donbass", "頓巴斯", "顿巴斯", "Донбасс"] },
  { canonical: "Kursk", patterns: ["Kursk", "庫爾斯克", "Курск"] },
  { canonical: "Taiwan Strait", patterns: ["Taiwan Strait", "台海", "台灣海峽", "臺灣海峽"] },
  { canonical: "South China Sea", patterns: ["South China Sea", "南海", "南中國海"] },
  { canonical: "Red Sea", patterns: ["Red Sea", "紅海", "红海"] },
  { canonical: "Black Sea", patterns: ["Black Sea", "黑海", "Чёрное море"] },
  { canonical: "Kowloon", patterns: ["Kowloon", "九龍", "九龙"] },
  { canonical: "New Territories", patterns: ["New Territories", "新界"] },
  { canonical: "Central, HK", patterns: ["Central", "中環"] },
  { canonical: "Admiralty, HK", patterns: ["Admiralty", "金鐘"] },
  { canonical: "Causeway Bay", patterns: ["Causeway Bay", "銅鑼灣"] },
  { canonical: "Wan Chai", patterns: ["Wan Chai", "灣仔"] },
  { canonical: "Mong Kok", patterns: ["Mong Kok", "旺角"] },
  { canonical: "Tsim Sha Tsui", patterns: ["Tsim Sha Tsui", "TST", "尖沙咀"] },
  { canonical: "Yau Ma Tei", patterns: ["Yau Ma Tei", "油麻地"] },
  { canonical: "Sham Shui Po", patterns: ["Sham Shui Po", "深水埗"] },
  { canonical: "Sha Tin", patterns: ["Sha Tin", "沙田"] },
  { canonical: "Tsuen Wan", patterns: ["Tsuen Wan", "荃灣"] },
  { canonical: "Tuen Mun", patterns: ["Tuen Mun", "屯門"] },
  { canonical: "Yuen Long", patterns: ["Yuen Long", "元朗"] },
  { canonical: "Kwun Tong", patterns: ["Kwun Tong", "觀塘"] },
  { canonical: "Tseung Kwan O", patterns: ["Tseung Kwan O", "將軍澳"] },
  { canonical: "Tung Chung", patterns: ["Tung Chung", "東涌"] },
  { canonical: "West Kowloon", patterns: ["West Kowloon", "西九龍"] },
];

const LAT_STOPWORDS = new Set([
  "The", "This", "That", "These", "Those", "Here", "There", "When", "Where", "While",
  "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday",
  "January", "February", "March", "April", "May", "June", "July", "August",
  "September", "October", "November", "December", "Breaking", "Update", "Updated",
  "Telegram", "Source", "Read", "More", "Click", "Watch", "Video", "Photo",
  "Forwarded", "Contact", "Channel", "Today", "Tomorrow", "Yesterday", "According",
  "However", "Meanwhile", "Furthermore", "Additionally", "First", "Second", "Third",
  "New", "High", "Low", "All", "Some", "Many", "Most", "After", "Before", "During",
  "President", "Prime", "Minister", "Deputy", "Secretary", "Chairman", "Chairwoman",
  "Director", "Commissioner", "Spokesperson", "Governor", "Senator", "Representative",
  "Chancellor", "Premier", "Mayor", "Judge", "Prosecutor", "General", "Admiral",
  "Commander", "Ambassador", "Chief", "Executive", "Officer", "Defense", "Defence",
  "Foreign", "Finance", "National", "Security", "Special", "Armed", "Forces",
  "Northern", "Southern", "Eastern", "Western", "United", "Royal", "Federal",
]);

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

// Precompile fast single-pass lookup indices for Nations & Locations (eliminates nested RegExp construction)
function buildDictionaryMatcher(entries: Array<{ canonical: string; patterns: string[] }>) {
  const asciiLookup = new Map<string, string>();
  const nonAsciiLookup = new Map<string, string>();
  const asciiPatterns: string[] = [];
  const nonAsciiPatterns: string[] = [];

  for (const entry of entries) {
    for (const pat of entry.patterns) {
      if (/^[\x00-\x7F]+$/.test(pat)) {
        asciiLookup.set(pat.toLowerCase(), entry.canonical);
        asciiPatterns.push(escapeRegExp(pat));
      } else {
        nonAsciiLookup.set(pat.toLowerCase(), entry.canonical);
        nonAsciiPatterns.push(escapeRegExp(pat));
      }
    }
  }

  // Sort longest-first so multi-word names match before abbreviations
  asciiPatterns.sort((a, b) => b.length - a.length);
  nonAsciiPatterns.sort((a, b) => b.length - a.length);

  const asciiRx = asciiPatterns.length
    ? new RegExp(`(?<![A-Za-z0-9])(?:${asciiPatterns.join("|")})(?![A-Za-z0-9])`, "gi")
    : null;
  const nonAsciiRx = nonAsciiPatterns.length
    ? new RegExp(`(?:${nonAsciiPatterns.join("|")})`, "gi")
    : null;

  return { asciiRx, asciiLookup, nonAsciiRx, nonAsciiLookup };
}

const NATION_MATCHER = buildDictionaryMatcher(NATION_ENTRIES);
const LOCATION_MATCHER = buildDictionaryMatcher(LOCATION_ENTRIES);

// Precompiled Extractor RegExps (Module-level for maximum throughput)
const RX_LATLON_DECIMAL =
  /(?<prefix>(?:lat(?:itude)?|coord(?:inates)?|gps|座標|經緯度|经纬度)\s*[:：=]?\s*)?(?<lat>[+-]?\d{1,2}\.\d{2,8})\s*(?<latDeg>°)?\s*(?<latHem>[NSns])?\s*[,;\/\s]+\s*(?:lon(?:gitude)?\s*[:：=]?\s*)?(?<lon>[+-]?\d{1,3}\.\d{2,8})\s*(?<lonDeg>°)?\s*(?<lonHem>[EWew])?/g;
const RX_LATLON_DMS =
  /(\d{1,2})\s*°\s*(\d{1,2})\s*[′']\s*(?:(\d{1,2}(?:\.\d+)?)\s*[″"]\s*)?([NSns])\s*[,;\s]+\s*(\d{1,3})\s*°\s*(\d{1,2})\s*[′']\s*(?:(\d{1,2}(?:\.\d+)?)\s*[″"]\s*)?([EWew])/g;

// English + Romanized Yue/Mandarin Addresses & Facilities
const RX_ADDR_EN =
  /\b(?:\d{1,5}(?:-\d{1,5})?\s+(?:[A-Z][A-Za-z0-9.'-]+\s+){1,4}(?:Street|St\.?|Avenue|Ave\.?|Road|Rd\.?|Boulevard|Blvd\.?|Lane|Ln\.?|Drive|Dr\.?|Court|Ct\.?|Way|Square|Sq\.?|Plaza|Place|Pl\.?|Terrace|Crescent|Quay|Promenade)|(?:10\s+)?Downing Street|White House|Kremlin|Pentagon|Capitol Hill|Westminster|Buckingham Palace|Élysée Palace|Elysee Palace|Zhongnanhai|Great Hall of the People|Tiananmen Square|Red Square|Times Square|Trafalgar Square|Piccadilly Circus|Wall Street|Champs-[EÉ]lys[eé]es|Queen'?s Road(?:\s+(?:Central|East|West))?|Hennessy Road|Nathan Road|Des Voeux Road(?:\s+(?:Central|West))?|Connaught Road(?:\s+(?:Central|West))?|Chater Road|Argyle Street|Sai Yeung Choi Street|Canton Road|Tamar Park|Chek Lap Kok|Victoria Harbour|Harbour City|Pacific Place|Langham Place|Chungking Mansions|Port of [A-Z][a-z]+|(?:[A-Z][A-Za-z0-9'&-]+\s+){1,3}(?:International Airport|Airport|Air Base|Airfield|Naval Base|Military Base|Army Base|Garrison|Embassy|Consulate|Hospital|Prison|Detention Cent(?:er|re)|Courthouse|High Court|Supreme Court|Headquarters|HQ|Train Station|Railway Station|Metro Station|MTR Station|Station|Terminal|Border Crossing|Checkpoint|Building|Tower|Center|Centre|Plaza|Mall|Square|Palace))\b/g;

// Translated Foreign Addresses/Landmarks & Native Chinese/Yue (廣東話/繁簡中文) Addresses
const RX_ADDR_CJK_TRANSLATED =
  /(?:唐寧街(?:\d+號)?|唐宁街(?:\d+号)?|賓夕法尼亞大道(?:\d+號)?|宾夕法尼亚大道(?:\d+号)?|香榭麗舍(?:大道|大街)|香榭丽舍(?:大道|大街)|第五大道|第五街|華爾街(?:\d+號)?|华尔街(?:\d+号)?|百老匯(?:大道)?|艦隊街|牛津街|攝政街|皮卡迪利(?:廣場|圓環)|特拉法加(?:廣場|廣塲)|愛麗舍宮|愛麗榭宮|白金漢宮|白金汉宫|肯辛頓宮|溫莎(?:城堡|堡)|西敏宮|威斯敏斯特(?:宮|教堂)|國會(?:山莊|山|大廈|大樓)|国会山|白宮|白宫|五角(?:大廈|大樓)|五角大楼|克里姆林宮|克里姆林宫|克宮|克宫|紅場|红场|盧比揚卡|中南海|人民大會堂|人民大会堂|天安門廣場|天安门广场|故宮博物院|青瓦台|龍山總統府|首相官邸|聯合國總部|联合国总部|世貿中心|時代(?:廣場|廣塲)|希斯(?:路|羅)機場|希思罗机场|蓋特威克機場|格域機場|史坦斯特機場|甘迺迪機場|肯尼迪机场|紐(?:華|瓦)克機場|戴高樂機場|法蘭克福機場|史基(?:浦|蒲)機場|羽田機場|成田機場|關西機場|仁川(?:國際)?機場|樟宜機場|赤鱲角機場|香港國際機場|桃園(?:國際)?機場|松山機場|大興(?:國際)?機場|首都(?:國際)?機場|啟德郵輪碼頭|啟德體育園|西九龍(?:高鐵)?站|高鐵西九龍站|紅磡(?:車|港鐵)?站|金鐘添馬公園|添馬艦|香港政府總部|政府總部|政府总部|禮賓府|中聯辦|中联办|國安公署|駐港部隊大廈|終審法院|高等法院|西九龍裁判法院|東區裁判法院|荔枝角收押所|赤柱監獄|壁屋監獄|羅湖口岸|落馬洲(?:支線)?口岸|皇崗口岸|深圳灣口岸|蓮塘口岸|港珠澳大橋口岸|太古廣場|國際金融中心|環球貿易廣場|朗豪坊|海港城|又一城|置地廣場|合和中心|長江集團中心|中銀大廈|匯豐總行大廈|香港會展中心|灣仔會展|彌敦道|皇后大道(?:中|東|西)?|軒尼詩道|干諾道(?:中|西)?|德輔道(?:中|西)?|遮打道|亞皆老街|西洋菜(?:南|北)?街|波斯富街|羅素街|廣東道|上海街|駱克道)/g;

const RX_CJK_CLAUSE_WORD_STOP =
  "(?:此次|本次|這次|这次|這個|这个|那個|那个|這些|这些|那些|只會|只会|不會|不会|不能|無法|无法|沒有|没有|不是|已經|已经|正在|將會|将会|可以|可能|需要|必須|必须|應該|应该|屬於|属于|進行|进行|帶來|带来|造成|導致|导致|影響|影响|維護|维护|升級|升级|處理|处理|預計|预计|僅對|仅对|只對|只对|因為|因为|所以|如果|但是|雖然|虽然|而且|並且|并且|或者|以及|關於|关于|對於|对于|針對|针对|由於|由于|為了|为了|通過|通过|根據|根据|按照|隨著|随着|我們|我们|你們|你们|他們|他们|大家|各位|用戶|用户|客戶|客户|部分|所有|一些|任何|宣布|宣佈|召開|召开|舉行|举行|舉辦|举办|參加|参加|出席|發起|发起|落實|落实|簽署|签署|公布|發布|发布|頒布|颁布|實施|实施|推動|推动|制定|修訂|修订|違反|违反|執行|执行|前往|抵達|抵达|來到|来到|位於|位于|[在於于從从向往赴抵到對对為为給给讓让使並并将將把被是由與与和及的了着著过過仅僅只就都也还還已此本该該其某各每])";

const RX_ADDR_CJK_STRUCTURED = new RegExp(
  `(?:[\\u4e00-\\u9fff]{2,6}(?:區|区|市|縣|县))?(?:[東西南北中]?[\\u4e00-\\u9fff]{2,8}(?:大道[東西南北中]?|馬路|马路|海旁|斜路|公路|街|道[東西南北中]?|路(?:[一二三四五六七八九十]+段)?|巷|弄|里|坊|徑))\\s*(?:\\d+(?:至\\d+)?[A-Za-z]?[號号]|[一二三四五六七八九十百千]+[號号])(?:\\s*\\d+[樓層层F字樓楼座室鋪舖])?|(?:(?!${RX_CJK_CLAUSE_WORD_STOP})[\\u4e00-\\u9fffA-Za-z0-9]){2,10}(?:\\d+[號号])?(?:商業大廈|商业大厦|工業大廈|工业大厦|工廈|商場|商场|廣場|廣塲|广场|大廈|大厦|大樓|大楼|機場|机场|火車站|火车站|高鐵站|高铁站|地鐵站|地铁站|港鐵站|碼頭|码头|口岸|海軍基地|空軍基地|軍事基地|基地|大使館|大使馆|總領事館|总领事馆|領事館|领事馆|法院|裁判法院|監獄|监狱|收押所|警署|警察總部|警察总部|政府總部|政府总部)`,
  "g"
);

const RX_ADDR_CJK_BLACKLIST =
  /^(?:這條|这條|这条|呢條|嗰條|一條|一条|整條|全條|大街|小巷|過馬|出街|逛街|行街|上路|問路|心路|活路|退路|後路|生路|死路|正路|歪路|大路|小路|中心|廣場舞|全場|現場|现场|商場內|大廈內|大樓內)/;

// Platforms & Handles
const RX_HANDLE = /(?:^|[\s(])(@[A-Za-z0-9_]{3,32})\b/g;
const RX_URL_PLAT =
  /\b(?:https?:\/\/)?(?:t\.me|x\.com|twitter\.com|youtube\.com|youtu\.be|github\.com|facebook\.com|instagram\.com|threads\.net|bsky\.app|lihkg\.com|substack\.com)\/[A-Za-z0-9_./-]+/gi;
const RX_PLAT_NAMED =
  /\b(?:Telegram|Signal|WhatsApp|YouTube|GitHub|TikTok|Instagram|Facebook|Twitter|Discord|Reddit|WeChat|Threads|Bluesky|Mastodon|Line|LIHKG|Douyin|Xiaohongshu|Bilibili)\b|連登|连登|微博|小紅書|小红书|抖音|微信|電報|电报/gi;

// Financial & Metrics
const RX_MONEY_EN =
  /(?:USD|EUR|GBP|HKD|MOP|TWD|RMB|CNY|JPY|KRW|AUD|CAD|SGD)?\s*(?:HK\$|US\$|NT\$|AU\$|S\$|\$|€|£|¥)\s?\d+(?:[.,]\d+)?\s*(?:trillion|billion|million|thousand|[TBMK]\b)?|\b\d+(?:[.,]\d+)?\s*(?:trillion|billion|million|thousand)\s*(?:dollars|USD|euros|EUR|pounds|GBP|yuan|RMB|CNY|yen|JPY|HKD)\b|\b\d+(?:\.\d+)?%|\b\d{1,4}\s*bps\b|\b\d{1,3}(?:,\d{3})+\s*(?:people|troops|soldiers|casualties|deaths|injured|protesters|voters|users|subscribers|shares|barrels|drones|missiles)\b/gi;
const RX_MONEY_CJK =
  /(?:(?:新台幣|新台币|港幣|港币|港元|澳門幣|澳门币|澳門元|人民幣|人民币|美元|美金|歐元|欧元|英鎊|英镑|日圓|日元)?\s*\d+(?:\.\d+)?[億亿萬万千百]*\s*(?:美元|美金|港元|港幣|港币|澳門元|澳門幣|台幣|台币|人民幣|人民币|歐元|欧元|英鎊|英镑|日圓|日元|元))|(?:\d+(?:\.\d+)?(?:%|％|個基點|个基点))|(?:\d+(?:\.\d+)?[億亿萬万千]?(?:人|名|架|枚|艘|輛|辆)(?:死亡|受傷|受伤|失蹤|失踪|被捕|參加|参加|失業|失业|軍人|军人|士兵|無人機|无人机|導彈|导弹|戰機|战机))/g;

// Organizations: General + Military Forces + Political Parties (EN, CJK/Yue, RU)
const RX_ORG_EN =
  /\b(?:[A-Z][A-Za-z0-9&'-]+\s+){1,4}(?:Inc\.?|Corp\.?|Corporation|Ltd\.?|LLC|PLC|Group|Holdings|Bank|Exchange|Agency|Ministry|Department|Committee|Commission|Council|Authority|Parliament|Congress|Senate|House|Court|Police|Bureau|Institute|University|College|Foundation|Federation|Union|Association|Alliance|Command|Airlines|Motors|Networks|Labs|AI|Media|Times|Post|News|Herald|Journal|Observatory|Fund)\b/g;

const RX_ORG_MILITARY_EN =
  /\b(?:(?:\d+(?:st|nd|rd|th)\s+)?(?:[A-Z][A-Za-z0-9.&'-]+\s+){0,3}(?:Armed Forces|Ground Forces|Air Force|Air Defence Forces|Air Defense Forces|Navy|Naval Fleet|Pacific Fleet|Black Sea Fleet|Northern Fleet|Baltic Fleet|Marine Corps|Marines|Special Forces|Special Operations|National Guard|Coast Guard|Border Guard|Mechanized Brigade|Armored Brigade|Assault Brigade|Airborne Brigade|Artillery Brigade|Brigade|Regiment|Battalion|Division|Squadron|Corps|Task Force|Militia|Paramilitary Forces|Defense Forces|Defence Forces|Revolutionary Guard|Guards|Reconnaissance)|Wagner Group|Azov Brigade|Iron Dome|IDF|AFU|UAF|PLA|PLAN|PLAAF|PLARF|IRGC|USSOCOM|CENTCOM|INDOPACOM|EUCOM|NORAD|RAF|USAF|USN|USMC|FSB|GRU|SVR|SBU|GUR|HUR|MI5|MI6|GCHQ|DGSE|Mossad|Shin Bet|SDF|PKK|YPG|RSF|SAF|Hamas|Hezbollah|Houthis|Taliban)\b/g;

const RX_ORG_PARTY_EN =
  /\b(?:(?:[A-Z][A-Za-z0-9&'-]+\s+){0,3}(?:Democratic Party|Republican Party|Labour Party|Conservative Party|Liberal Party|Liberal Democratic Party|Socialist Party|Communist Party|Green Party|Libertarian Party|Nationalist Party|Reform Party|Civic Party|People'?s Party|Political Party|Party|Coalition|Bloc|Caucus|Parliamentary Group|Political Front)|GOP|DNC|RNC|CCP|CPC|KMT|DPP|TPP|LDP|CDU|CSU|SPD|FDP|AfD|SNP|DUP|BJP|INC|ANC|PAP|DAB|FTU|NPP|Likud|Fidesz|Syriza|Podemos|Sinn F[eé]in|National Rally|Reform UK)\b/g;

const RX_ORG_ACRO =
  /\b(?:NATO|WHO|IMF|WTO|UN|UNESCO|UNHCR|UNICEF|FBI|CIA|NSA|SEC|DOJ|DOD|FED|ECB|OPEC|BRICS|ASEAN|APEC|NASA|SpaceX|OpenAI|Anthropic|Google|DeepMind|Mistral|xAI|Apple|Microsoft|Meta|Nvidia|NVIDIA|Tesla|Amazon|TSMC|ASML|Intel|AMD|ARM|ByteDance|Tencent|Alibaba|Huawei|Samsung|Sony|HKEX|NYSE|NASDAQ|Binance|Coinbase|ICAC|Reuters|Bloomberg|BBC|CNN|AP|AFP|SCMP|Xinhua|TASS)\b/g;

const RX_ORG_CJK = new RegExp(
  `(?:中國人民解放軍|中国人民解放军|人民解放軍|人民解放军|中國共產黨|中国共产党|中共|中國國民黨|中国国民党|國民黨|国民党|民主進步黨|民主进步党|民進黨|民进党|台灣民眾黨|民众党|時代力量|民主建港協進聯盟|民建聯|香港工會聯合會|工聯會|新民黨|經民聯|公民黨|自由黨|民主黨|民主党|社民連|實政圓桌|自民黨|自民党|立憲民主黨|公明黨|維新會|共和黨|共和党|工黨|工党|保守黨|保守党|綠黨|绿党|統一俄羅斯黨|人民行動黨|執政黨|执政党|在野黨|反对派联盟|反對派聯盟|革命衛隊|革命卫队|國民警衛隊|国民警卫队|自衛隊|自卫队|維和部隊|特種部隊|特种部队|海軍陸戰隊|國防軍|武警部隊|武警|海警局|海警|廉政公署|警務處|國安處|入境處|海關|懲教署|金管局|證監會|证监会|港交所|聯準會|美联储|美聯儲|央視|央视|新華社|新华社|路透社|彭博社|美聯社|美联社|法新社|南華早報|南华早报|明報|星島日報|香港電台|無線電視|國軍|美軍|美军|俄軍|俄军|烏軍|乌军|以軍|以军|日軍|韓軍|英軍|法軍|北約部隊|聯軍|國務院|国务院|立法院|行政院|司法院|監察院|监察院|參議院|参议院|眾議院|众议院|下議院|下议院|上議院|上议院|中科院|中國科學院|中国科学院|中情局|聯調局|联调局|國安局|国安局|移民局|稅務局|税务局|民航局|氣象局|气象局|消防署|警視廳|警视厅|衛健委|卫健委|發改委|发改委)` +
    `|(?:(?:(?!${RX_CJK_CLAUSE_WORD_STOP})[\\u4e00-\\u9fff]){0,4}(?:外交|國防|国防|財政|财政|商務|商务|司法|內政|内政|教育|衛生|卫生|交通|能源|農業|农业|科技|工業|工业|民政|公安|國安|国安|安全|情報|情报|軍情|军情|海關|海关|稅務|税务|移民|入境|警務|警务|消防|民航|氣象|气象|統計|统计|審計|审计|郵政|邮政|專利|专利|市場監管|市场监管|生態環境|生态环境|自然資源|自然资源|應急管理|应急管理|文化旅遊|文化旅游|中央宣傳|中央宣传|統戰|统战|總參謀|总参谋|參謀|参谋|國務|国务|最高人民|科學|科学|工程|社會科學|社会科学)(?:部|局|署|院|廳|厅)(?![分署门門长長件位落队隊下首曲部面势勢限子士名]))` +
    `|(?:(?!${RX_CJK_CLAUSE_WORD_STOP})[\\u4e00-\\u9fffA-Za-z0-9第]){2,8}(?:有限公司|股份有限公司|科技公司|公司|集團|集团|控股|銀行|银行|交易所|委員會|委员会|管理局|監管局|监管局|檢察院|检察院|最高法院|高等法院|地方法院|人民法院|裁判法院|警署|警察局|公安局|警方|檢方|检方|大學|大学|學院|学院|研究所|研究院|學會|协会|協會|聯合會|联合会|基金會|基金会|政黨|政党|黨團|戰區|战区|軍區|军区|艦隊|舰队|軍團|兵團|航空兵|裝甲師|步兵師|機械化旅|摩步旅|空降旅|砲兵旅|特戰旅|陸戰旅|防衛省|總參謀部|军情局|軍情局|安全局|情報局|中央銀行|中央银行|通訊社|通讯社|電視台|电视台|日報|日报|時報|时报|周刊)`,
  "g"
);

const RX_ORG_RU =
  /(?<![А-Яа-яЁёA-Za-z0-9_])(?:ВСУ|ВС РФ|ЧВК Вагнер|Росгвардия|ГРУ|ФСБ|СБУ|ГУР|МО РФ|СВР|Единая Россия|КПРФ|ЛДПР|Яблоко|ЦБ РФ|МИД РФ|(?:\d+-я\s+)?[А-ЯЁA-Z][а-яёА-ЯЁa-zA-Z-]{2,24}\s+(?:бригада|дивизия|армия|флот|полк|батальон|партия|министерство|комитет))(?![А-Яа-яЁёA-Za-z0-9_])/g;

// Job Positions & Persons (EN, CJK/Yue, RU)
const RX_ROLE_PERSON_EN =
  /\b(President|Prime Minister|Deputy Prime Minister|Minister|Secretary of State|Defense Secretary|Defence Secretary|Treasury Secretary|CEO|Chief Executive Officer|CFO|CTO|COO|Chief Executive|Chairman|Chairwoman|Director|Commissioner|Spokesperson|Spokeswoman|Spokesman|Press Secretary|Governor|Senator|Representative|Chancellor|Premier|Mayor|Judge|Prosecutor|General|Admiral|Commander|Ambassador|Special Envoy|Secretary-General)\s+([A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+(?:\s+(?:(?:van|von|de|al|bin)\s+)?[A-Z][A-Za-zÀ-ÖØ-öø-ÿ'-]+){1,2})/g;

const RX_ROLE_STANDALONE_EN =
  /\b(President|Prime Minister|Deputy Prime Minister|Secretary of State|Defense Minister|Defence Minister|Foreign Minister|Finance Minister|Chief Executive Officer|Chief Executive|CEO|CFO|CTO|Chairman|Chairwoman|Central Bank Governor|Attorney General|Supreme Leader|Speaker of the House|Secretary-General|Special Envoy|High Representative|Commander-in-Chief)\b/g;

const RX_ROLE_PERSON_CJK =
  /(特首|行政長官|行政长官|政務司司長|政务司司长|財政司司長|财政司司长|律政司司長|律政司司长|副司長|副司长|司長|司长|總統|总统|副總統|副总统|總理|总理|副總理|副总理|首相|國務卿|国务卿|外長|外长|外交部長|外交部长|防長|防长|國防部長|国防部长|財長|财长|財政部長|财政部长|主席|副主席|執行長|执行长|行政總裁|行政总裁|首席執行官|首席执行官|總裁|总裁|副總裁|副总裁|董事長|董事长|副董事長|副董事长|總編輯|总编辑|創辦人|创办人|聯合創辦人|联合创办人|秘書長|秘书长|主任|局長|局长|處長|处长|署長|署长|專員|专员|市長|市长|省長|省长|州長|州长|議員|议员|立法會議員|立法会议员|區議員|区议员|國會議員|国会议员|發言人|发言人|大使|特使|將軍|将军|司令員|司令员|司令|總參謀長|总参谋长|法官|檢察官|检察官)([\u4e00-\u9fff]{2,4})/g;

const RX_CJK_ROLE_STANDALONE =
  /(?:行政長官|行政长官|特首|政務司司長|政务司司长|財政司司長|财政司司长|律政司司長|律政司司长|國務卿|国务卿|外交部長|外交部长|國防部長|国防部长|財政部長|财政部长|行政總裁|行政总裁|首席執行官|首席执行官|秘書長|秘书长|總參謀長|总参谋长|檢察官|检察官|新聞秘書|新闻秘书|發言人|发言人)/g;

const RX_PERSON_EN =
  /\b([A-Z][a-zÀ-ÖØ-öø-ÿ]{1,15}(?:\s+[A-Z]\.)?\s+(?:(?:van|von|de|la|al|bin|Mc|Mac|O')\s*)?[A-Z][a-zÀ-ÖØ-öø-ÿ'-]{1,20}(?:\s+[A-Z][a-zÀ-ÖØ-öø-ÿ'-]{1,18})?)\b/g;

const RX_PERSON_RU =
  /(?<![А-Яа-яЁёA-Za-z0-9_])([А-ЯЁ][а-яё]{1,18}\s+[А-ЯЁ][а-яё]{2,22})(?![А-Яа-яЁёA-Za-z0-9_])/g;

const RX_CJK_PERSON_CUE =
  /(?:^|[，。；：\s「『（(])([\u4e00-\u9fff]{2,3})(?:表示|指出|強調|透露|稱|說|批評|警告|宣布|簽署|會見|訪問|出席|回應|認為|呼籲)/g;

const CJK_PERSON_STOP = new Set([
  "今天", "昨天", "明天", "日前", "目前", "今年", "去年", "明年", "最近", "同時",
  "此外", "另外", "然而", "但是", "不過", "因此", "所以", "我們", "他們", "她們",
  "大家", "記者", "消息", "報導", "報道", "當局", "政府", "官方", "方面", "部門",
  "專家", "學者", "分析", "調查", "報告", "文件", "聲明", "公告", "會議", "法院",
  "警方", "軍方", "市場", "公司", "企業", "銀行", "機構", "組織", "國家", "地區",
  "香港", "台灣", "中國", "美國", "英國", "日本", "韓國", "俄國", "烏方", "美方",
  "中方", "英方", "日方", "韓方", "俄方", "以方", "民眾", "市民", "網友", "網民",
]);

function stripCjkLeadNoise(raw: string): string {
  return stripCjkLeadNoiseExtended(raw);
}

// Events & Incidents (multi-word summit/event phrases matched BEFORE bare G7/G20 acronyms)
const RX_EVENT_EN =
  /\b(?:(?:[A-Z][A-Za-z0-9-]+\s+){1,2}(?:Summit|Ministerial|Election|By-election|Referendum|Hearing|Protests?|Rally|March|Offensive|Ceasefire|Sanctions?|Inquiry|Trial|Verdict|Earthquake|Typhoon|IPO|Earnings)|World Economic Forum|Munich Security Conference|UN General Assembly|Operation\s+[A-Z][A-Za-z0-9-]+|Signal No\.\s*\d+|G7|G20|COP\d{2}|Davos)\b/g;
const RX_CJK_EVENT_VERB_STOP =
  "(?:宣布|宣佈|召開|召开|舉行|举行|舉辦|举办|參加|参加|出席|發起|发起|總部|总部|[在於于從从向並并将把被是由與与和及的了])";
const RX_EVENT_CJK = new RegExp(
  `(?:八號風球|八号风球|九號風球|九号风球|十號風球|十号风球|黑色暴雨警告|施政報告|施政报告|財政預算案|财政预算案|全國兩會|全国两会|兩會|两会|三中全會|三中全会|奧運會|奥运会|世界盃|世界杯|亞洲盃|亚洲杯|進博會|进博会)|(?:${RX_CJK_EVENT_VERB_STOP}*)((?:(?!${RX_CJK_EVENT_VERB_STOP})[\\u4e00-\\u9fffA-Za-z0-9]){2,10}(?:峰會|峰会|大選|大选|選舉|选举|補選|补选|初選|初选|公投|聽證會|听证会|抗議|抗议|遊行|游行|示威|罷工|罢工|罷課|罢课|演習|演习|軍演|军演|停火|審判|审判|判決|判决|宣判|記者會|记者会|論壇|论坛|暴動|暴动|衝突|冲突|地震|風災|风灾|颱風|台风|襲擊|袭击))`,
  "g"
);

// Products / Assets / Laws
const RX_ASSET_LAW_EN =
  /\b(?:(?:[A-Z][A-Za-z0-9-]+\s+){1,3}(?:Act|Bill|Treaty|Accord|Agreement|Resolution|Charter|Directive|Regulation|Ordinance|Law|Sanctions Package)|Article\s+\d+|Section\s+\d+|Resolution\s+\d+|Basic Law|National Security Law|GDPR|CHIPS Act|NDAA|AI Act|GPT-\d[A-Za-z0-9.-]*|ChatGPT|Claude\s*\d?(?:\.\d)?|Gemini\s*\d?(?:\.\d)?|Llama\s*\d?(?:\.\d)?|Bitcoin|Ethereum|Solana|Ripple|BTC|ETH|USDT|USDC|SOL|XRP|BNB|F-16|F-35|Su-35|J-20|HIMARS|ATACMS|Storm Shadow|Patriot|Starlink|iPhone\s*\d*|MacBook|Hang Seng Index|S&P 500|Nasdaq|Dow Jones)\b/g;
const RX_CJK_LAW_VERB_STOP =
  "(?:宣布|宣佈|落實|落实|通過|通过|簽署|签署|公布|發布|发布|頒布|颁布|實施|实施|推動|推动|推行|制定|修訂|修订|違反|违反|執行|执行|總部|总部|[在於于從从向並并将把被是由與与和及的了])";
const RX_ASSET_LAW_CJK = new RegExp(
  `(?:《[^》]{2,30}》|香港基本法|基本法|香港國安法|香港国安法|國安法|国安法|維護國家安全條例|维护国家安全条例|第23條|第23条|廿三條|廿三条|恆生指數|恒生指數|恒生指数|標普500|标普500|納斯達克|纳斯达克|道瓊斯|道琼斯|比特幣|比特币|以太幣|以太币)|(?:${RX_CJK_LAW_VERB_STOP}*)((?:(?!${RX_CJK_LAW_VERB_STOP})[\\u4e00-\\u9fffA-Za-z0-9]){2,10}(?:法案|條例|条例|法例|協議|协议|條約|条约|憲法|宪法|決議|决议|白皮書|白皮书|關稅|关税|晶片|芯片|飛彈|飞弹|導彈|导弹|戰機|战机|無人機|无人机))`,
  "g"
);

// Precompiled Relation Cue RegExps (EN, Traditional/Simplified ZH, Yue, RU)
const RX_REL_ROLE =
  /\b(?:appointed|named|elected|serves as|acting|former|as the)\b|擔任|担任|出任|任職|任职|兼任|獲委任|获委任|就任|назван|назначен/i;
const RX_REL_LOC =
  /\b(?:in|at|to|from|near|visited|met in|based in)\b|(?:^|[\sА-Яа-яЁё])(?:в|на|из)(?=\s)|посетил|прибыл|находится|在|於|于|抵|赴|前往|到訪|到访|位於|位于|坐落|駐|驻/i;
const RX_REL_ISSUE =
  /\b(?:sign|signed|pass|passed|issue|issued|announce|announced|launch|launched|propose|proposed|release|released|enact|enacted|tabled)\b|簽署|签署|通過|通过|公布|發布|发布|發表|发表|提出|推出|頒布|颁布|立法|выпустил|подписал|принял|опубликовал/i;
const RX_REL_FUND =
  /\b(?:invest|invested|fund|funded|pay|paid|grant|granted|fine|fined|spend|spent|donate|donated|raise|raised|worth|budget|aid|billion|million)\b|投資|投资|撥款|拨款|資助|资助|罰款|罚款|捐款|援助|花費|花费|總值|总值|集資|融資|融资|億|亿|萬|万|инвестировал|выделил|оштрафовал|профинансировал/i;
const RX_REL_OP_BY =
  /\b(?:operat(?:e|ed|es|ing)|own|owned|run|official|channel|account|via|posted|managed by)\b|營運|运营|經營|经营|官方|隸屬|隶属|帳號|账号|頻道|频道|由.*負責|由.*负责|управляет|управляется|принадлежит/i;
const RX_REL_HOSTILE =
  /\b(?:sanction|sanctioned|sue|sued|attack|attacked|struck|strike|arrest|arrested|charge|charged|ban|banned|probe|probed|condemn|condemned|accuse|accused|warn|warned|oppose|opposed|clash|clashed|retaliat(?:e|ed|ing)|critic(?:ize|ized|ises|ised|izing|ising)?|slam|slammed|rebuke|rebuked|denounce|denounced|blame|blamed)\b|制裁|起訴|起诉|控告|檢控|检控|攻擊|攻击|打擊|打击|逮捕|拘捕|禁止|封殺|封杀|調查|调查|譴責|谴责|指控|警告|反對|反对|衝突|冲突|批評|批评|指責|指责|炮轟|炮轰|駁斥|驳斥|санкц|обвинил|атаковал|запретил|арестовал|осудил|раскритиковал/i;
const RX_REL_OPPOSE =
  /\b(?:sanction|sanctioned|condemn|condemned|oppose|opposed|clash|clashed|dispute|disputed|critic(?:ize|ized|ises|ised|izing|ising)?|boycott|boycotted|slam|slammed|rebuke|rebuked|denounce|denounced)\b|反對|反对|批評|批评|指責|指责|衝突|冲突|爭議|争议|制裁|譴責|谴责|抵制|炮轟|炮轰|против|осудил|раскритиковал|возразил/i;
const RX_REL_COOP =
  /\b(?:met|meet|partner|partnered|agree|agreed|ally|allied|cooperat(?:e|ed|ing)|joint|support|supported|welcome|welcomed|pact|deal)\b|會見|会见|會談|会谈|會晤|会晤|合作|結盟|结盟|簽約|签约|同意|支持|聯手|联手|共同|攜手|携手|встретился|договорился|подписал соглашение|поддержал|сотруднич/i;

interface SentenceSlice {
  text: string;
  startOffset: number;
  endOffset: number;
}

function splitSentencesWithOffsets(text: string): SentenceSlice[] {
  if (!text) return [];
  const rx = /(?<!\d)(?<=[.!?。！？\n])(?<!\b(?:U\.S|U\.K|U\.N|E\.U|Mr|Ms|Mrs|Dr|St|Mt|No|Lt|Col|Gen|Sgt|Cmdr|Inc|Ltd|Corp|Co|vs)\.)(?<!\b[A-Z]\.)\s+|\n+/g;
  const result: SentenceSlice[] = [];
  let lastIdx = 0;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const raw = text.slice(lastIdx, m.index);
    const trimmed = raw.trim();
    if (trimmed.length >= 4) {
      const leadSpaces = raw.indexOf(trimmed);
      const startOffset = lastIdx + Math.max(0, leadSpaces);
      result.push({
        text: trimmed,
        startOffset,
        endOffset: startOffset + trimmed.length,
      });
    }
    lastIdx = m.index + m[0].length;
  }
  if (lastIdx < text.length) {
    const raw = text.slice(lastIdx);
    const trimmed = raw.trim();
    if (trimmed.length >= 4) {
      const leadSpaces = raw.indexOf(trimmed);
      const startOffset = lastIdx + Math.max(0, leadSpaces);
      result.push({
        text: trimmed,
        startOffset,
        endOffset: startOffset + trimmed.length,
      });
    }
  }
  return result;
}

function splitSentences(text: string): string[] {
  return splitSentencesWithOffsets(text).map((s) => s.text);
}

export function extractNerSinglePostLocal(
  postKey: string,
  timestampMs: number,
  text: string,
  meta?: { author?: string; forwardTarget?: string; contactName?: string }
): { entities: ExtractedPostEntity[]; relations: ExtractedPostRelation[] } {
  const entities: ExtractedPostEntity[] = [];
  const relations: ExtractedPostRelation[] = [];
  const seenEntityMap = new Map<string, ExtractedPostEntity>();
  const seenRelKey = new Set<string>();

  const pushEntity = (
    name: string,
    canonical: string,
    nerClass: NerClassId,
    quote: string
  ): ExtractedPostEntity | null => {
    const cleanName = name.trim();
    const cleanCanonical = canonical.trim();
    if (!cleanName || !cleanCanonical || cleanCanonical.length < 2 || cleanCanonical.length > 90) {
      return null;
    }
    const k = normalizeEntityKey(nerClass, cleanCanonical);
    const existing = seenEntityMap.get(k);
    if (existing) {
      return existing;
    }
    const ent: ExtractedPostEntity = {
      name: cleanName,
      canonical: cleanCanonical,
      nerClass,
      quote: quote.slice(0, 200),
    };
    seenEntityMap.set(k, ent);
    entities.push(ent);
    return ent;
  };

  const pushRelation = (
    subj: { name: string; nerClass: NerClassId },
    rel: RelationClassId,
    obj: { name: string; nerClass: NerClassId },
    quote: string,
    confidence: number
  ) => {
    if (!subj.name || !obj.name) return;
    if (subj.name.toLowerCase() === obj.name.toLowerCase()) return;
    const key = `${subj.name.toLowerCase()}|${rel}|${obj.name.toLowerCase()}`;
    if (seenRelKey.has(key)) return;
    seenRelKey.add(key);
    relations.push({
      subject: subj.name,
      subjectClass: subj.nerClass,
      relationClass: rel,
      object: obj.name,
      objectClass: obj.nerClass,
      quote: quote.slice(0, 220),
      confidence,
    });
  };

  // Structured Telegram post metadata
  if (meta?.contactName) {
    pushEntity(meta.contactName, meta.contactName, "person", `Contact: ${meta.contactName}`);
  }
  if (meta?.forwardTarget) {
    const fwdHandle = meta.forwardTarget.startsWith("@")
      ? meta.forwardTarget
      : `@${meta.forwardTarget}`;
    pushEntity(fwdHandle, fwdHandle, "platform", `Forwarded from ${fwdHandle}`);
  }

  const sentences = splitSentences(text);

  for (const sentence of sentences) {
    const sentEntities: ExtractedPostEntity[] = [];
    const sentEntityKeys = new Set<string>();
    const sentBoundaryIndex = buildCjkWordBoundaryIndex(sentence);

    const addSentEntity = (
      name: string,
      canonical: string,
      nerClass: NerClassId
    ) => {
      const e = pushEntity(name, canonical, nerClass, sentence);
      if (e) {
        const k = normalizeEntityKey(e.nerClass, e.canonical);
        if (!sentEntityKeys.has(k)) {
          sentEntityKeys.add(k);
          sentEntities.push(e);
        }
      }
      return e;
    };

    // 1. Nations (single-pass precompiled regex matchers)
    if (NATION_MATCHER.asciiRx) {
      NATION_MATCHER.asciiRx.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = NATION_MATCHER.asciiRx.exec(sentence)) !== null) {
        const canon = NATION_MATCHER.asciiLookup.get(m[0].toLowerCase());
        if (canon) addSentEntity(m[0], canon, "nation");
      }
    }
    if (NATION_MATCHER.nonAsciiRx) {
      NATION_MATCHER.nonAsciiRx.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = NATION_MATCHER.nonAsciiRx.exec(sentence)) !== null) {
        const canon = NATION_MATCHER.nonAsciiLookup.get(m[0].toLowerCase());
        if (canon) addSentEntity(m[0], canon, "nation");
      }
    }

    // 2. Locations (places + lat,long decimal & DMS coordinates)
    if (LOCATION_MATCHER.asciiRx) {
      LOCATION_MATCHER.asciiRx.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = LOCATION_MATCHER.asciiRx.exec(sentence)) !== null) {
        const canon = LOCATION_MATCHER.asciiLookup.get(m[0].toLowerCase());
        if (canon) addSentEntity(m[0], canon, "location");
      }
    }
    if (LOCATION_MATCHER.nonAsciiRx) {
      LOCATION_MATCHER.nonAsciiRx.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = LOCATION_MATCHER.nonAsciiRx.exec(sentence)) !== null) {
        const canon = LOCATION_MATCHER.nonAsciiLookup.get(m[0].toLowerCase());
        if (canon) addSentEntity(m[0], canon, "location");
      }
    }

    // 2b. Decimal lat,long coordinates -> location
    RX_LATLON_DECIMAL.lastIndex = 0;
    let dm: RegExpExecArray | null;
    while ((dm = RX_LATLON_DECIMAL.exec(sentence)) !== null) {
      const g = dm.groups;
      if (!g) continue;
      const hasMarker = Boolean(g.prefix || g.latDeg || g.latHem || g.lonDeg || g.lonHem);
      const latFrac = (g.lat.split(".")[1] || "").length;
      const lonFrac = (g.lon.split(".")[1] || "").length;
      if (!hasMarker && (latFrac < 3 || lonFrac < 3)) continue;

      let latVal = parseFloat(g.lat);
      let lonVal = parseFloat(g.lon);
      if (g.latHem && g.latHem.toUpperCase() === "S") latVal = -Math.abs(latVal);
      if (g.lonHem && g.lonHem.toUpperCase() === "W") lonVal = -Math.abs(lonVal);

      if (
        Number.isFinite(latVal) &&
        Number.isFinite(lonVal) &&
        Math.abs(latVal) <= 90 &&
        Math.abs(lonVal) <= 180 &&
        !(latVal === 0 && lonVal === 0)
      ) {
        const canon = `${latVal.toFixed(4)}, ${lonVal.toFixed(4)}`;
        addSentEntity(dm[0].trim(), canon, "location");
      }
    }

    // 2c. DMS coordinates -> location
    RX_LATLON_DMS.lastIndex = 0;
    while ((dm = RX_LATLON_DMS.exec(sentence)) !== null) {
      const latD = Number(dm[1]);
      const latM = Number(dm[2]);
      const latS = Number(dm[3] || 0);
      const latH = dm[4].toUpperCase();
      const lonD = Number(dm[5]);
      const lonM = Number(dm[6]);
      const lonS = Number(dm[7] || 0);
      const lonH = dm[8].toUpperCase();
      if (latD <= 90 && lonD <= 180 && latM < 60 && lonM < 60 && latS < 60 && lonS < 60) {
        let decLat = latD + latM / 60 + latS / 3600;
        let decLon = lonD + lonM / 60 + lonS / 3600;
        if (latH === "S") decLat = -decLat;
        if (lonH === "W") decLon = -decLon;
        const canon = `${decLat.toFixed(4)}, ${decLon.toFixed(4)}`;
        addSentEntity(dm[0].trim(), canon, "location");
      }
    }

    // 3. Addresses & Facilities (structured HK/TW/CN streets matched alongside translated landmarks, deduplicating left-bleed)
    RX_ADDR_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ADDR_EN)) {
      const val = m[0].trim();
      addSentEntity(val, val, "address");
    }
    const translatedCjkAddrs: string[] = [];
    RX_ADDR_CJK_TRANSLATED.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ADDR_CJK_TRANSLATED)) {
      const val = m[0].trim();
      translatedCjkAddrs.push(val);
    }
    const structuredCjkAddrs: string[] = [];
    RX_ADDR_CJK_STRUCTURED.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ADDR_CJK_STRUCTURED)) {
      const val = validateAndCleanCjkEntitySpan(m[0], "address", sentence);
      if (!val || val.length < 3 || RX_ADDR_CJK_BLACKLIST.test(val)) continue;
      if (m.index != null) {
        const rel = m[0].indexOf(val);
        const adjStart = m.index + Math.max(0, rel);
        const adjEnd = adjStart + val.length;
        if (!isAlignedToCjkWordBoundaries(sentBoundaryIndex, adjStart, adjEnd)) {
          continue;
        }
      }
      // Skip if structured match merely prepends noise to an already-recognized translated address with no trailing street number
      const isLeftBleedOverTranslated = translatedCjkAddrs.some(
        (tr) => val.length > tr.length && val.endsWith(tr)
      );
      if (isLeftBleedOverTranslated) continue;
      structuredCjkAddrs.push(val);
    }
    for (const val of structuredCjkAddrs) {
      addSentEntity(val, val, "address");
    }
    for (const val of translatedCjkAddrs) {
      // Avoid emitting bare road (e.g., "彌敦道", "亞皆老街") when a numbered address ("彌敦道300號", "旺角亞皆老街8號") was already added
      const supersededByNumbered = structuredCjkAddrs.some((st) => {
        const idx = st.indexOf(val);
        return (
          idx !== -1 &&
          st.length > val.length &&
          /^\d|[一二三四五六七八九十]/.test(st.slice(idx + val.length))
        );
      });
      if (!supersededByNumbered) {
        addSentEntity(val, val, "address");
      }
    }

    // 4. Platforms & Handles
    RX_HANDLE.lastIndex = 0;
    for (const m of sentence.matchAll(RX_HANDLE)) {
      addSentEntity(m[1], m[1], "platform");
    }
    RX_URL_PLAT.lastIndex = 0;
    for (const m of sentence.matchAll(RX_URL_PLAT)) {
      const val = m[0].replace(/[.,;)]+$/, "");
      addSentEntity(val, val, "platform");
    }
    RX_PLAT_NAMED.lastIndex = 0;
    for (const m of sentence.matchAll(RX_PLAT_NAMED)) {
      addSentEntity(m[0], m[0], "platform");
    }

    // 5. Financial & Metrics
    RX_MONEY_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_MONEY_EN)) {
      const val = m[0].trim();
      addSentEntity(val, val, "financial_metric");
    }
    RX_MONEY_CJK.lastIndex = 0;
    for (const m of sentence.matchAll(RX_MONEY_CJK)) {
      const val = m[0].trim();
      addSentEntity(val, val, "financial_metric");
    }

    // 6. Organizations (General + Military Forces + Political Parties + Acronyms + RU + CJK/Yue)
    RX_ORG_MILITARY_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ORG_MILITARY_EN)) {
      const val = m[0].trim().replace(/^(?:The|A|An)\s+/i, "");
      if (!LAT_STOPWORDS.has(val)) addSentEntity(val, val, "organization");
    }
    RX_ORG_PARTY_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ORG_PARTY_EN)) {
      const val = m[0].trim().replace(/^(?:The|A|An)\s+/i, "");
      if (!LAT_STOPWORDS.has(val)) addSentEntity(val, val, "organization");
    }
    RX_ORG_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ORG_EN)) {
      const val = m[0].trim().replace(/^(?:The|A|An)\s+/i, "");
      if (!LAT_STOPWORDS.has(val)) addSentEntity(val, val, "organization");
    }
    RX_ORG_ACRO.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ORG_ACRO)) {
      addSentEntity(m[0], m[0], "organization");
    }
    RX_ORG_CJK.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ORG_CJK)) {
      const val = validateAndCleanCjkEntitySpan(m[0], "organization", sentence);
      if (!val || val.length < 2) continue;
      if (m.index != null) {
        const rel = m[0].indexOf(val);
        const adjStart = m.index + Math.max(0, rel);
        const adjEnd = adjStart + val.length;
        if (!isAlignedToCjkWordBoundaries(sentBoundaryIndex, adjStart, adjEnd)) {
          continue;
        }
      }
      addSentEntity(val, val, "organization");
    }
    RX_ORG_RU.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ORG_RU)) {
      addSentEntity(m[0].trim(), m[0].trim(), "organization");
    }

    // 7. Job Position + Adjacent Person pairing
    RX_ROLE_PERSON_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ROLE_PERSON_EN)) {
      const role = addSentEntity(m[1].trim(), m[1].trim(), "job_position");
      const personCand = m[2].trim();
      if (!isPlausibleLatinPersonName(personCand, sentence)) continue;
      const person = addSentEntity(personCand, personCand, "person");
      if (role && person) {
        pushRelation(
          { name: person.canonical, nerClass: "person" },
          "holds_role",
          { name: role.canonical, nerClass: "job_position" },
          sentence,
          0.9
        );
      }
    }
    RX_ROLE_STANDALONE_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ROLE_STANDALONE_EN)) {
      addSentEntity(m[1].trim(), m[1].trim(), "job_position");
    }

    RX_ROLE_PERSON_CJK.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ROLE_PERSON_CJK)) {
      const roleStr = m[1].trim();
      const candName = m[2]
        .trim()
        .replace(/(?:前往|抵達|來到|表示|指出|強調|透露|宣布|宣佈|簽署|會見|訪問|出席|回應|認為|呼籲|[今昨明將並在於與及說稱會被的向到赴前])$/, "")
        .replace(/[今昨明將並在於與及說稱表示會被的向到前]+$/g, "");
      addSentEntity(roleStr, roleStr, "job_position");
      const validPerson = validateAndCleanCjkEntitySpan(candName, "person", sentence);
      if (
        validPerson &&
        validPerson.length >= 2 &&
        !CJK_PERSON_STOP.has(validPerson) &&
        !/[的是在與和及並將稱表示說會被]/.test(validPerson)
      ) {
        addSentEntity(validPerson, validPerson, "person");
        pushRelation(
          { name: validPerson, nerClass: "person" },
          "holds_role",
          { name: roleStr, nerClass: "job_position" },
          sentence,
          0.88
        );
      }
    }
    RX_CJK_ROLE_STANDALONE.lastIndex = 0;
    for (const m of sentence.matchAll(RX_CJK_ROLE_STANDALONE)) {
      addSentEntity(m[0].trim(), m[0].trim(), "job_position");
    }

    // 8. Standalone Person Names (EN, RU, CJK speech/action cue)
    RX_PERSON_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_PERSON_EN)) {
      const candidate = m[1].trim();
      const words = candidate.split(/\s+/);
      if (words.some((w) => LAT_STOPWORDS.has(w))) continue;
      if (!isPlausibleLatinPersonName(candidate, sentence, { fromRuleRegex: true })) {
        continue;
      }
      const lowerCand = candidate.toLowerCase();
      const alreadyCaptured = sentEntities.some(
        (e) =>
          e.canonical.toLowerCase() === lowerCand ||
          e.canonical.toLowerCase().includes(lowerCand)
      );
      if (!alreadyCaptured) {
        addSentEntity(candidate, candidate, "person");
      }
    }

    RX_PERSON_RU.lastIndex = 0;
    for (const m of sentence.matchAll(RX_PERSON_RU)) {
      const cand = m[1].trim();
      const lowerCand = cand.toLowerCase();
      if (!sentEntities.some((e) => e.canonical.toLowerCase().includes(lowerCand))) {
        addSentEntity(cand, cand, "person");
      }
    }

    RX_CJK_PERSON_CUE.lastIndex = 0;
    for (const m of sentence.matchAll(RX_CJK_PERSON_CUE)) {
      const cand = validateAndCleanCjkEntitySpan(m[1], "person", sentence);
      if (
        cand &&
        cand.length >= 2 &&
        !CJK_PERSON_STOP.has(cand) &&
        !sentEntities.some((e) => e.canonical.includes(cand))
      ) {
        addSentEntity(cand, cand, "person");
      }
    }

    // 9. Events & Incidents
    RX_EVENT_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_EVENT_EN)) {
      addSentEntity(m[0].trim(), m[0].trim(), "event");
    }
    RX_EVENT_CJK.lastIndex = 0;
    for (const m of sentence.matchAll(RX_EVENT_CJK)) {
      const val = validateAndCleanCjkEntitySpan(m[1] || m[0], "event", sentence);
      if (val && val.length >= 3) addSentEntity(val, val, "event");
    }

    // 10. Products / Assets / Laws
    RX_ASSET_LAW_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ASSET_LAW_EN)) {
      addSentEntity(m[0].trim(), m[0].trim(), "asset_law");
    }
    RX_ASSET_LAW_CJK.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ASSET_LAW_CJK)) {
      const val = validateAndCleanCjkEntitySpan(
        (m[1] || m[0]).replace(/[《》]/g, ""),
        "asset_law",
        sentence
      );
      if (val && val.length >= 3) {
        addSentEntity(val, val, "asset_law");
      }
    }

    // Sentence-level Relation Linking among detected entities
    linkRelationsInSentence(sentence, sentEntities, pushRelation);
  }

  return { entities, relations };
}

type RelationPusher = (
  subj: { name: string; nerClass: NerClassId },
  rel: RelationClassId,
  obj: { name: string; nerClass: NerClassId },
  quote: string,
  confidence: number
) => void;

function linkRelationsInSentence(
  sentence: string,
  sentEntities: ExtractedPostEntity[],
  pushRelation: RelationPusher
): void {
  if (sentEntities.length < 2) return;

  const actors = sentEntities.filter(
    (e) => e.nerClass === "person" || e.nerClass === "organization" || e.nerClass === "nation"
  );
  const places = sentEntities.filter(
    (e) => e.nerClass === "address" || e.nerClass === "location" || e.nerClass === "nation"
  );
  const events = sentEntities.filter((e) => e.nerClass === "event");
  const laws = sentEntities.filter((e) => e.nerClass === "asset_law");
  const metrics = sentEntities.filter((e) => e.nerClass === "financial_metric");
  const platforms = sentEntities.filter((e) => e.nerClass === "platform");
  const roles = sentEntities.filter((e) => e.nerClass === "job_position");
  const facilities = sentEntities.filter((e) => e.nerClass === "address");

  const primaryActor = actors[0] || null;

  // holds_role: link person/actor with adjacent role when present
  if (actors.length >= 1 && roles.length >= 1) {
    const p = actors.find((a) => a.nerClass === "person") || actors[0];
    const hasRoleCue = RX_REL_ROLE.test(sentence);
    pushRelation(
      { name: p.canonical, nerClass: p.nerClass },
      "holds_role",
      { name: roles[0].canonical, nerClass: "job_position" },
      sentence,
      hasRoleCue ? 0.84 : 0.78
    );
  }

  const personActor = actors.find((a) => a.nerClass === "person");
  const orgActor = actors.find((a) => a.nerClass === "organization");
  if (personActor && orgActor) {
    pushRelation(
      { name: personActor.canonical, nerClass: "person" },
      "affiliated_with",
      { name: orgActor.canonical, nerClass: "organization" },
      sentence,
      0.76
    );
  }

  // located_at (actors or events -> address/location/nation)
  if (primaryActor && places.length >= 1) {
    const targetPlace = places.find((pl) => pl.canonical !== primaryActor.canonical);
    if (targetPlace) {
      const hasCue = RX_REL_LOC.test(sentence);
      if (hasCue || targetPlace.nerClass === "address") {
        pushRelation(
          { name: primaryActor.canonical, nerClass: primaryActor.nerClass },
          "located_at",
          { name: targetPlace.canonical, nerClass: targetPlace.nerClass },
          sentence,
          hasCue ? 0.8 : 0.68
        );
      }
    }
  }
  if (events.length >= 1 && places.length >= 1) {
    pushRelation(
      { name: events[0].canonical, nerClass: "event" },
      "located_at",
      { name: places[0].canonical, nerClass: places[0].nerClass },
      sentence,
      0.75
    );
  }

  // participated_in
  if (primaryActor && events.length >= 1) {
    pushRelation(
      { name: primaryActor.canonical, nerClass: primaryActor.nerClass },
      "participated_in",
      { name: events[0].canonical, nerClass: "event" },
      sentence,
      0.77
    );
  }

  // issued_or_authored
  if (primaryActor && laws.length >= 1 && RX_REL_ISSUE.test(sentence)) {
    pushRelation(
      { name: primaryActor.canonical, nerClass: primaryActor.nerClass },
      "issued_or_authored",
      { name: laws[0].canonical, nerClass: "asset_law" },
      sentence,
      0.8
    );
  }

  // transferred_or_funded
  if (primaryActor && metrics.length >= 1 && RX_REL_FUND.test(sentence)) {
    const recipient = actors[1] || places[0];
    pushRelation(
      { name: primaryActor.canonical, nerClass: primaryActor.nerClass },
      "transferred_or_funded",
      recipient
        ? { name: recipient.canonical, nerClass: recipient.nerClass }
        : { name: metrics[0].canonical, nerClass: "financial_metric" },
      sentence,
      0.75
    );
  }

  // operated_by (platform or facility -> actor)
  if (platforms.length >= 1 && primaryActor && primaryActor.nerClass !== "platform") {
    if (RX_REL_OP_BY.test(sentence)) {
      pushRelation(
        { name: platforms[0].canonical, nerClass: "platform" },
        "operated_by",
        { name: primaryActor.canonical, nerClass: primaryActor.nerClass },
        sentence,
        0.74
      );
    }
  } else if (facilities.length >= 1 && orgActor && RX_REL_OP_BY.test(sentence)) {
    pushRelation(
      { name: facilities[0].canonical, nerClass: "address" },
      "operated_by",
      { name: orgActor.canonical, nerClass: "organization" },
      sentence,
      0.72
    );
  }

  // Actor-to-Actor relations: opposed_to / targets_or_acts_on / cooperated_with
  if (actors.length >= 2) {
    const isHostile = RX_REL_HOSTILE.test(sentence);
    const isOpposed = isHostile && RX_REL_OPPOSE.test(sentence);
    const isCoop = !isHostile && RX_REL_COOP.test(sentence);
    if (isHostile || isCoop) {
      const a1 = actors[0];
      const a2 = actors[1];
      pushRelation(
        { name: a1.canonical, nerClass: a1.nerClass },
        isHostile ? (isOpposed ? "opposed_to" : "targets_or_acts_on") : "cooperated_with",
        { name: a2.canonical, nerClass: a2.nerClass },
        sentence,
        isHostile ? 0.79 : 0.77
      );
    }
  }
}

const RX_CJK_PERSON_TITLE_PREFIX =
  /^(?:行政長官|行政长官|特首|副總統|副总统|總統|总统|副總理|副总理|總理|总理|首相|國務卿|国务卿|外長|外长|防長|防长|財長|财长|主席|執行長|执行长|市長|市长|州長|州长|部長|部长|局長|局长|司長|司长|司令|大使|將軍|将军)([\u4e00-\u9fff]{2,4})$/;

function canonicalizeMlSpan(
  spanText: string,
  nerClass: NerClassId,
  contextSentence?: string
): { name: string; canonical: string; nerClass: NerClassId } | null {
  let clean = spanText
    .trim()
    .replace(/^[「『《"'（(\s]+|[」』》"'）)\s。，；：,.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();

  if (!clean || clean.length < 2 || clean.length > 85) return null;
  if (/^(?:https?:\/\/|@)/i.test(clean)) return null;

  if (nerClass === "person") {
    const strippedRole = clean.match(RX_CJK_PERSON_TITLE_PREFIX);
    if (strippedRole && strippedRole[1]) {
      clean = strippedRole[1];
    }
    if (CJK_PERSON_STOP.has(clean) || LAT_STOPWORDS.has(clean)) return null;
  }

  const cjkValidated = validateAndCleanCjkEntitySpan(clean, nerClass, contextSentence);
  if (!cjkValidated) return null;
  const latinValidated = validateLatinEntitySpan(cjkValidated, nerClass, contextSentence);
  if (!latinValidated) return null;
  clean = latinValidated;

  if (nerClass === "address" && RX_ADDR_CJK_BLACKLIST.test(clean)) return null;

  const lower = clean.toLowerCase();
  const nationCanon =
    NATION_MATCHER.asciiLookup.get(lower) || NATION_MATCHER.nonAsciiLookup.get(lower);
  if (nationCanon) {
    return { name: clean, canonical: nationCanon, nerClass: "nation" };
  }
  const locCanon =
    LOCATION_MATCHER.asciiLookup.get(lower) || LOCATION_MATCHER.nonAsciiLookup.get(lower);
  if (locCanon && (nerClass === "location" || nerClass === "nation")) {
    return { name: clean, canonical: locCanon, nerClass: "location" };
  }

  return { name: clean, canonical: clean, nerClass };
}

export function extractNerSinglePostHybrid(
  postKey: string,
  timestampMs: number,
  text: string,
  mlSpans: WorkerMlSpan[],
  meta?: { author?: string; forwardTarget?: string; contactName?: string }
): { entities: ExtractedPostEntity[]; relations: ExtractedPostRelation[] } {
  // Start with deterministic structured + rule extraction, then fuse GLiNER neural spans
  // per sentence so multilingual (ZH/YUE/RU/EN) names, orgs, locations, and roles participate
  // directly in sentence relation linking.
  const entities: ExtractedPostEntity[] = [];
  const relations: ExtractedPostRelation[] = [];
  const seenEntityMap = new Map<string, ExtractedPostEntity>();
  const seenRelKey = new Set<string>();

  const pushEntity = (
    name: string,
    canonical: string,
    nerClass: NerClassId,
    quote: string
  ): ExtractedPostEntity | null => {
    const cleanName = name.trim();
    const cleanCanonical = canonical.trim();
    if (!cleanName || !cleanCanonical || cleanCanonical.length < 2 || cleanCanonical.length > 90) {
      return null;
    }
    const k = normalizeEntityKey(nerClass, cleanCanonical);
    const existing = seenEntityMap.get(k);
    if (existing) return existing;
    const ent: ExtractedPostEntity = {
      name: cleanName,
      canonical: cleanCanonical,
      nerClass,
      quote: quote.slice(0, 200),
    };
    seenEntityMap.set(k, ent);
    entities.push(ent);
    return ent;
  };

  const pushRelation: RelationPusher = (subj, rel, obj, quote, confidence) => {
    if (!subj.name || !obj.name) return;
    if (subj.name.toLowerCase() === obj.name.toLowerCase()) return;
    const key = `${subj.name.toLowerCase()}|${rel}|${obj.name.toLowerCase()}`;
    if (seenRelKey.has(key)) return;
    seenRelKey.add(key);
    relations.push({
      subject: subj.name,
      subjectClass: subj.nerClass,
      relationClass: rel,
      object: obj.name,
      objectClass: obj.nerClass,
      quote: quote.slice(0, 220),
      confidence,
    });
  };

  if (meta?.contactName) {
    pushEntity(meta.contactName, meta.contactName, "person", `Contact: ${meta.contactName}`);
  }
  if (meta?.forwardTarget) {
    const fwdHandle = meta.forwardTarget.startsWith("@")
      ? meta.forwardTarget
      : `@${meta.forwardTarget}`;
    pushEntity(fwdHandle, fwdHandle, "platform", `Forwarded from ${fwdHandle}`);
  }

  const sentences = splitSentencesWithOffsets(text);
  const consumedMlIndices = new Set<number>();

  for (const sent of sentences) {
    const sentence = sent.text;
    const sentEntities: ExtractedPostEntity[] = [];
    const sentEntityKeys = new Set<string>();
    const sentBoundaryIndex = buildCjkWordBoundaryIndex(sentence);
    const protectedRanges: Array<{ start: number; end: number }> = [];

    const addSentEntity = (
      name: string,
      canonical: string,
      nerClass: NerClassId
    ) => {
      const e = pushEntity(name, canonical, nerClass, sentence);
      if (e) {
        const k = normalizeEntityKey(e.nerClass, e.canonical);
        if (!sentEntityKeys.has(k)) {
          sentEntityKeys.add(k);
          sentEntities.push(e);
        }
      }
      return e;
    };

    // A. High-precision deterministic structured matchers (coordinates, addresses, handles, metrics, dictionaries)
    if (NATION_MATCHER.asciiRx) {
      NATION_MATCHER.asciiRx.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = NATION_MATCHER.asciiRx.exec(sentence)) !== null) {
        const canon = NATION_MATCHER.asciiLookup.get(m[0].toLowerCase());
        if (canon) addSentEntity(m[0], canon, "nation");
      }
    }
    if (NATION_MATCHER.nonAsciiRx) {
      NATION_MATCHER.nonAsciiRx.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = NATION_MATCHER.nonAsciiRx.exec(sentence)) !== null) {
        const canon = NATION_MATCHER.nonAsciiLookup.get(m[0].toLowerCase());
        if (canon) addSentEntity(m[0], canon, "nation");
      }
    }
    if (LOCATION_MATCHER.asciiRx) {
      LOCATION_MATCHER.asciiRx.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = LOCATION_MATCHER.asciiRx.exec(sentence)) !== null) {
        const canon = LOCATION_MATCHER.asciiLookup.get(m[0].toLowerCase());
        if (canon) addSentEntity(m[0], canon, "location");
      }
    }
    if (LOCATION_MATCHER.nonAsciiRx) {
      LOCATION_MATCHER.nonAsciiRx.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = LOCATION_MATCHER.nonAsciiRx.exec(sentence)) !== null) {
        const canon = LOCATION_MATCHER.nonAsciiLookup.get(m[0].toLowerCase());
        if (canon) addSentEntity(m[0], canon, "location");
      }
    }

    RX_LATLON_DECIMAL.lastIndex = 0;
    let dm: RegExpExecArray | null;
    while ((dm = RX_LATLON_DECIMAL.exec(sentence)) !== null) {
      const g = dm.groups;
      if (!g) continue;
      const hasMarker = Boolean(g.prefix || g.latDeg || g.latHem || g.lonDeg || g.lonHem);
      const latFrac = (g.lat.split(".")[1] || "").length;
      const lonFrac = (g.lon.split(".")[1] || "").length;
      if (!hasMarker && (latFrac < 3 || lonFrac < 3)) continue;
      let latVal = parseFloat(g.lat);
      let lonVal = parseFloat(g.lon);
      if (g.latHem && g.latHem.toUpperCase() === "S") latVal = -Math.abs(latVal);
      if (g.lonHem && g.lonHem.toUpperCase() === "W") lonVal = -Math.abs(lonVal);
      if (
        Number.isFinite(latVal) &&
        Number.isFinite(lonVal) &&
        Math.abs(latVal) <= 90 &&
        Math.abs(lonVal) <= 180 &&
        !(latVal === 0 && lonVal === 0)
      ) {
        protectedRanges.push({
          start: sent.startOffset + dm.index,
          end: sent.startOffset + dm.index + dm[0].length,
        });
        addSentEntity(dm[0].trim(), `${latVal.toFixed(4)}, ${lonVal.toFixed(4)}`, "location");
      }
    }

    RX_LATLON_DMS.lastIndex = 0;
    while ((dm = RX_LATLON_DMS.exec(sentence)) !== null) {
      const latD = Number(dm[1]);
      const latM = Number(dm[2]);
      const latS = Number(dm[3] || 0);
      const latH = dm[4].toUpperCase();
      const lonD = Number(dm[5]);
      const lonM = Number(dm[6]);
      const lonS = Number(dm[7] || 0);
      const lonH = dm[8].toUpperCase();
      if (latD <= 90 && lonD <= 180 && latM < 60 && lonM < 60 && latS < 60 && lonS < 60) {
        let decLat = latD + latM / 60 + latS / 3600;
        let decLon = lonD + lonM / 60 + lonS / 3600;
        if (latH === "S") decLat = -decLat;
        if (lonH === "W") decLon = -decLon;
        protectedRanges.push({
          start: sent.startOffset + dm.index,
          end: sent.startOffset + dm.index + dm[0].length,
        });
        addSentEntity(dm[0].trim(), `${decLat.toFixed(4)}, ${decLon.toFixed(4)}`, "location");
      }
    }

    RX_ADDR_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ADDR_EN)) {
      const val = m[0].trim();
      if (m.index != null) {
        protectedRanges.push({
          start: sent.startOffset + m.index,
          end: sent.startOffset + m.index + m[0].length,
        });
      }
      addSentEntity(val, val, "address");
    }
    const translatedCjkAddrs: string[] = [];
    RX_ADDR_CJK_TRANSLATED.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ADDR_CJK_TRANSLATED)) {
      if (m.index != null) {
        protectedRanges.push({
          start: sent.startOffset + m.index,
          end: sent.startOffset + m.index + m[0].length,
        });
      }
      translatedCjkAddrs.push(m[0].trim());
    }
    const structuredCjkAddrs: string[] = [];
    RX_ADDR_CJK_STRUCTURED.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ADDR_CJK_STRUCTURED)) {
      const val = validateAndCleanCjkEntitySpan(m[0], "address", sentence);
      if (!val || val.length < 3 || RX_ADDR_CJK_BLACKLIST.test(val)) continue;
      if (m.index != null) {
        const rel = m[0].indexOf(val);
        const adjStart = m.index + Math.max(0, rel);
        const adjEnd = adjStart + val.length;
        if (!isAlignedToCjkWordBoundaries(sentBoundaryIndex, adjStart, adjEnd)) {
          continue;
        }
      }
      if (translatedCjkAddrs.some((tr) => val.length > tr.length && val.endsWith(tr))) continue;
      if (m.index != null) {
        protectedRanges.push({
          start: sent.startOffset + m.index,
          end: sent.startOffset + m.index + m[0].length,
        });
      }
      structuredCjkAddrs.push(val);
    }
    for (const val of structuredCjkAddrs) addSentEntity(val, val, "address");
    for (const val of translatedCjkAddrs) {
      const superseded = structuredCjkAddrs.some((st) => {
        const idx = st.indexOf(val);
        return idx !== -1 && st.length > val.length && /^\d|[一二三四五六七八九十]/.test(st.slice(idx + val.length));
      });
      if (!superseded) addSentEntity(val, val, "address");
    }

    RX_HANDLE.lastIndex = 0;
    for (const m of sentence.matchAll(RX_HANDLE)) {
      if (m.index != null) {
        protectedRanges.push({
          start: sent.startOffset + m.index,
          end: sent.startOffset + m.index + m[0].length,
        });
      }
      addSentEntity(m[1], m[1], "platform");
    }
    RX_URL_PLAT.lastIndex = 0;
    for (const m of sentence.matchAll(RX_URL_PLAT)) {
      const val = m[0].replace(/[.,;)]+$/, "");
      if (m.index != null) {
        protectedRanges.push({
          start: sent.startOffset + m.index,
          end: sent.startOffset + m.index + m[0].length,
        });
      }
      addSentEntity(val, val, "platform");
    }
    RX_PLAT_NAMED.lastIndex = 0;
    for (const m of sentence.matchAll(RX_PLAT_NAMED)) {
      addSentEntity(m[0], m[0], "platform");
    }

    RX_MONEY_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_MONEY_EN)) {
      if (m.index != null) {
        protectedRanges.push({
          start: sent.startOffset + m.index,
          end: sent.startOffset + m.index + m[0].length,
        });
      }
      addSentEntity(m[0].trim(), m[0].trim(), "financial_metric");
    }
    RX_MONEY_CJK.lastIndex = 0;
    for (const m of sentence.matchAll(RX_MONEY_CJK)) {
      if (m.index != null) {
        protectedRanges.push({
          start: sent.startOffset + m.index,
          end: sent.startOffset + m.index + m[0].length,
        });
      }
      addSentEntity(m[0].trim(), m[0].trim(), "financial_metric");
    }

    // B. Fuse GLiNER neural spans anchored inside this sentence
    const mlCoveredRanges: Array<{ start: number; end: number }> = [];
    for (let i = 0; i < mlSpans.length; i++) {
      if (consumedMlIndices.has(i)) continue;
      const ms = mlSpans[i];
      const inBounds =
        ms.start >= sent.startOffset - 2 && ms.end <= sent.endOffset + 2;
      if (!inBounds && !sentence.includes(ms.spanText)) continue;
      consumedMlIndices.add(i);

      // Keep deterministic coordinate/handle/money/street matches if overlapping
      const hitsProtected = protectedRanges.some(
        (pr) => ms.start < pr.end && ms.end > pr.start
      );
      if (hitsProtected && ms.nerClass !== "person" && ms.nerClass !== "organization") {
        continue;
      }

      const relStart = ms.start - sent.startOffset;
      const relEnd = ms.end - sent.startOffset;
      if (
        relStart >= 0 &&
        relEnd > relStart &&
        relEnd <= sentence.length &&
        !isAlignedToCjkWordBoundaries(sentBoundaryIndex, relStart, relEnd)
      ) {
        continue;
      }

      const norm = canonicalizeMlSpan(ms.spanText, coerceNerClass(ms.nerClass), sentence);
      if (!norm) continue;
      addSentEntity(norm.name, norm.canonical, norm.nerClass);
      mlCoveredRanges.push({ start: ms.start, end: ms.end });
    }

    // C. Supplement with explicit Role+Person & domain acronyms/laws not already covered by ML
    RX_ORG_ACRO.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ORG_ACRO)) {
      addSentEntity(m[0], m[0], "organization");
    }
    RX_ROLE_PERSON_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ROLE_PERSON_EN)) {
      const role = addSentEntity(m[1].trim(), m[1].trim(), "job_position");
      const personCand = m[2].trim();
      if (!isPlausibleLatinPersonName(personCand, sentence)) continue;
      const person = addSentEntity(personCand, personCand, "person");
      if (role && person) {
        pushRelation(
          { name: person.canonical, nerClass: "person" },
          "holds_role",
          { name: role.canonical, nerClass: "job_position" },
          sentence,
          0.9
        );
      }
    }
    RX_ROLE_PERSON_CJK.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ROLE_PERSON_CJK)) {
      const roleStr = m[1].trim();
      const candName = m[2]
        .trim()
        .replace(/(?:前往|抵達|抵达|來到|来到|表示|指出|強調|强调|透露|宣布|宣佈|簽署|签署|會見|会见|訪問|访问|出席|回應|回应|認為|认为|呼籲|呼吁|[今昨明將并在於與及說稱會被的向到赴前])$/, "")
        .replace(/[今昨明將并在於與及說稱會被的向到前]+$/g, "");
      addSentEntity(roleStr, roleStr, "job_position");
      const validPerson = validateAndCleanCjkEntitySpan(candName, "person", sentence);
      if (
        validPerson &&
        validPerson.length >= 2 &&
        !CJK_PERSON_STOP.has(validPerson) &&
        !/[的是在與和及並將稱表示說會被与并称说会]/.test(validPerson)
      ) {
        addSentEntity(validPerson, validPerson, "person");
        pushRelation(
          { name: validPerson, nerClass: "person" },
          "holds_role",
          { name: roleStr, nerClass: "job_position" },
          sentence,
          0.88
        );
      }
    }
    RX_ASSET_LAW_EN.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ASSET_LAW_EN)) {
      addSentEntity(m[0].trim(), m[0].trim(), "asset_law");
    }
    RX_ASSET_LAW_CJK.lastIndex = 0;
    for (const m of sentence.matchAll(RX_ASSET_LAW_CJK)) {
      const val = validateAndCleanCjkEntitySpan(
        (m[1] || m[0]).replace(/[《》]/g, ""),
        "asset_law",
        sentence
      );
      if (val && val.length >= 3) addSentEntity(val, val, "asset_law");
    }

    // D. Sentence-level relation linking over fused entities
    linkRelationsInSentence(sentence, sentEntities, pushRelation);
  }

  return { entities, relations };
}

export function extractNerBatchLocal(
  channelId: string,
  batchPosts: Array<{
    postKey: string;
    timestampMs: number;
    text: string;
    author?: string;
    forwardTarget?: string;
    contactName?: string;
  }>
): PostNerExtractionRecord[] {
  const now = Date.now();
  return batchPosts.map((item) => {
    const { entities, relations } = extractNerSinglePostLocal(
      item.postKey,
      item.timestampMs,
      item.text,
      {
        author: item.author,
        forwardTarget: item.forwardTarget,
        contactName: item.contactName,
      }
    );
    return {
      id: `${channelId}::${item.postKey}`,
      channelId,
      postKey: item.postKey,
      timestampMs: item.timestampMs,
      extractorVersion: EXPLORER_NER_EXTRACTOR_VERSION,
      engine: "local",
      localTier: "rules",
      entities,
      relations,
      updatedAt: now,
    };
  });
}

// ---------------------------------------------------------------------------
// Batch Orchestrator (/api/gemini/ner + IndexedDB cache + Local Fallback)
// ---------------------------------------------------------------------------

export interface RunNerBatchOptions {
  channelName: string;
  posts: any[];
  existingRecords: PostNerExtractionRecord[];
  forceReextract?: boolean;
  useLocalMl?: boolean;
  onlyUpgradeRuleRecords?: boolean;
  signal?: AbortSignal;
  getLiveRecords?: () => PostNerExtractionRecord[];
  entityMergeRules?: ChannelEntityMergeRule[];
  getEntityMergeRules?: () => ChannelEntityMergeRule[];
  onProgress?: (progress: NerBatchProgress) => void;
  onRecordsUpdated?: (allRecords: PostNerExtractionRecord[]) => void;
}

export function mergeNerRecordBatch(
  liveRecords: PostNerExtractionRecord[],
  incomingBatch: PostNerExtractionRecord[],
  options?: { respectManualEdited?: boolean; protectedAfterMs?: number }
): { mergedRecords: PostNerExtractionRecord[]; acceptedBatch: PostNerExtractionRecord[] } {
  const byPostKey = new Map<string, PostNerExtractionRecord>();
  for (const rec of liveRecords) {
    if (rec && rec.postKey) byPostKey.set(rec.postKey, rec);
  }

  const respectManual = options?.respectManualEdited !== false;
  const protectedAfterMs = options?.protectedAfterMs ?? Infinity;
  const acceptedBatch: PostNerExtractionRecord[] = [];

  for (const rec of incomingBatch) {
    if (!rec || !rec.postKey) continue;
    const current = byPostKey.get(rec.postKey);
    if (
      current?.manualEdited &&
      (respectManual || (current.manualEditedAt || 0) >= protectedAfterMs)
    ) {
      continue;
    }
    byPostKey.set(rec.postKey, rec);
    acceptedBatch.push(rec);
  }

  return {
    mergedRecords: Array.from(byPostKey.values()),
    acceptedBatch,
  };
}

export async function runChannelNerExtractionBatch(
  options: RunNerBatchOptions
): Promise<{
  records: PostNerExtractionRecord[];
  progress: NerBatchProgress;
  aborted: boolean;
}> {
  const batchStartedAt = Date.now();
  const channelId = normalizeNerChannelKey(options.channelName);
  const existingMap = new Map<string, PostNerExtractionRecord>();
  if (!options.forceReextract || options.onlyUpgradeRuleRecords) {
    for (const rec of options.existingRecords) {
      if (!rec || rec.channelId !== channelId) continue;
      existingMap.set(rec.postKey, rec);
    }
  }

  const candidatePosts: Array<{
    postKey: string;
    timestampMs: number;
    dateLabel: string;
    text: string;
    author?: string;
    forwardTarget?: string;
    contactName?: string;
  }> = [];

  for (const post of options.posts || []) {
    const postKey = String(post?.key || post?.id || "").trim();
    if (!postKey) continue;

    const text = extractPostPlainText(post);
    if (!text || text.length < 3) continue;

    const existingRec = existingMap.get(postKey);
    if (options.onlyUpgradeRuleRecords) {
      if (!isRecordUpgradeableToCurrentMl(existingRec, channelId, text)) continue;
    } else if (!options.forceReextract) {
      if (
        existingRec &&
        isNerRecordCurrent(existingRec, channelId, Boolean(options.useLocalMl), text)
      ) {
        continue;
      }
    }

    const timestampMs = extractExplorerPostTimestampMs(post);
    const contact = post?.data?.contact;
    const contactName =
      contact && typeof contact === "object"
        ? [contact.first_name, contact.last_name].filter(Boolean).join(" ").trim()
        : undefined;

    let forwardTarget: string | undefined;
    if (typeof post?.data?.forward_url === "string") {
      const m = post.data.forward_url.match(/t\.me\/([^/]+)/i);
      if (m && m[1]) forwardTarget = m[1];
    }

    candidatePosts.push({
      postKey,
      timestampMs,
      dateLabel: formatNerTimestamp(timestampMs),
      text: text.slice(0, 2400),
      author: post?.data?.author || post?.data?.user || undefined,
      forwardTarget,
      contactName,
    });
  }

  const totalToProcess = candidatePosts.length;
  const cachedSkipped = existingMap.size;

  const progress: NerBatchProgress = {
    done: 0,
    total: totalToProcess,
    cachedSkipped,
    engine: null,
    localTier: null,
    failedBatches: 0,
    lastError: null,
  };

  if (totalToProcess === 0) {
    options.onProgress?.({ ...progress });
    return {
      records: options.getLiveRecords
        ? options.getLiveRecords()
        : Array.from(existingMap.values()),
      progress,
      aborted: false,
    };
  }

  options.onProgress?.({ ...progress });

  const mapGeminiExtractionsToRecords = (
    chunkItems: typeof candidatePosts,
    extractions: any[]
  ): PostNerExtractionRecord[] => {
    const byKey = new Map<string, any>();
    for (const ex of extractions) {
      if (ex && ex.postKey) byKey.set(String(ex.postKey), ex);
    }
    const now = Date.now();
    return chunkItems.map((c) => {
      const raw = byKey.get(c.postKey);
      const rawEntities = Array.isArray(raw?.entities) ? raw.entities : [];
      const rawRelations = Array.isArray(raw?.relations) ? raw.relations : [];

      const cleanEntities: ExtractedPostEntity[] = rawEntities
        .filter((e: any) => e && (e.canonical || e.name))
        .map((e: any) => ({
          name: String(e.name || e.canonical).trim(),
          canonical: String(e.canonical || e.name).trim(),
          nerClass: coerceNerClass(e.nerClass),
          quote: String(e.quote || "").trim().slice(0, 220),
        }));

      const cleanRelations: ExtractedPostRelation[] = rawRelations
        .filter((r: any) => r && r.subject && r.object)
        .map((r: any) => ({
          subject: String(r.subject).trim(),
          subjectClass: coerceNerClass(r.subjectClass),
          relationClass: coerceRelationClass(r.relationClass),
          object: String(r.object).trim(),
          objectClass: coerceNerClass(r.objectClass),
          quote: String(r.quote || "").trim().slice(0, 240),
          confidence: Math.min(1, Math.max(0.1, Number(r.confidence ?? 0.85))),
        }));

      return {
        id: `${channelId}::${c.postKey}`,
        channelId,
        postKey: c.postKey,
        timestampMs: c.timestampMs,
        extractorVersion: EXPLORER_NER_EXTRACTOR_VERSION,
        engine: "gemini" as const,
        entities: cleanEntities,
        relations: cleanRelations,
        updatedAt: now,
      };
    });
  };

  const callDirectGeminiNer = async (
    chunkItems: typeof candidatePosts,
    apiKey: string,
    signal?: AbortSignal
  ): Promise<any[] | null> => {
    const inputPosts = chunkItems.map((c) => ({
      postKey: c.postKey,
      dateLabel: c.dateLabel,
      author: c.author || "",
      text: c.text.slice(0, 2400),
    }));
    const systemInstruction = `You are a strict multilingual Named Entity Recognition (NER) and Relation Extraction analyst inspecting posts from channel "${String(options.channelName || "unknown")}".
For every input post, extract named entities and directed/undirected relations grounded strictly in the post text.
Allowed nerClass values (exactly 10): person, organization, nation, job_position, location, address, event, platform, asset_law, financial_metric.
Allowed relationClass values (exactly 10): holds_role, affiliated_with, located_at, participated_in, targets_or_acts_on, issued_or_authored, cooperated_with, opposed_to, transferred_or_funded, operated_by.
Rules:
1. Canonicalize entity names cleanly (e.g. "US" / "U.S." -> "United States" for canonical, keep exact surface span in name).
2. Always include a concise verbatim quote snippet from that post supporting each entity and relation.
3. Preserve exact postKey values.`;

    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemInstruction }] },
          contents: [{ role: "user", parts: [{ text: JSON.stringify(inputPosts) }] }],
          generationConfig: {
            responseMimeType: "application/json",
            responseSchema: {
              type: "OBJECT",
              properties: {
                extractions: {
                  type: "ARRAY",
                  items: {
                    type: "OBJECT",
                    properties: {
                      postKey: { type: "STRING" },
                      entities: {
                        type: "ARRAY",
                        items: {
                          type: "OBJECT",
                          properties: {
                            name: { type: "STRING" },
                            canonical: { type: "STRING" },
                            nerClass: { type: "STRING" },
                            quote: { type: "STRING" },
                          },
                          required: ["name", "canonical", "nerClass", "quote"],
                        },
                      },
                      relations: {
                        type: "ARRAY",
                        items: {
                          type: "OBJECT",
                          properties: {
                            subject: { type: "STRING" },
                            subjectClass: { type: "STRING" },
                            relationClass: { type: "STRING" },
                            object: { type: "STRING" },
                            objectClass: { type: "STRING" },
                            quote: { type: "STRING" },
                            confidence: { type: "NUMBER" },
                          },
                          required: [
                            "subject",
                            "subjectClass",
                            "relationClass",
                            "object",
                            "objectClass",
                            "quote",
                            "confidence",
                          ],
                        },
                      },
                    },
                    required: ["postKey", "entities", "relations"],
                  },
                },
              },
              required: ["extractions"],
            },
          },
        }),
      }
    );
    if (!res.ok) return null;
    const json = await res.json().catch(() => null);
    const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!rawText) return null;
    const parsed = JSON.parse(rawText);
    return Array.isArray(parsed?.extractions) ? parsed.extractions : [];
  };

  const GEMINI_CHUNK_SIZE = 20;
  const LOCAL_CHUNK_SIZE = 80;
  const LOCAL_ML_CHUNK_SIZE = 12;
  const storedGeminiKey =
    typeof localStorage !== "undefined" ? localStorage.getItem("gemini_api_key") || "" : "";
  const backendCap = await probeApiBackend();
  let serverNerEndpointMissing = !backendCap.hasApiBackend;
  let geminiUnavailable =
    (!backendCap.hasApiBackend && !storedGeminiKey) ||
    (backendCap.hasApiBackend && !backendCap.serverHasGeminiKey && !storedGeminiKey);
  let usedGemini = false;
  let usedLocal = false;
  let usedLocalMl = false;
  let localMlBroken = false;

  let cursor = 0;
  while (cursor < candidatePosts.length) {
    if (options.signal?.aborted) {
      return {
        records: options.getLiveRecords
          ? options.getLiveRecords()
          : Array.from(existingMap.values()),
        progress,
        aborted: true,
      };
    }

    const useMlForChunk = geminiUnavailable && Boolean(options.useLocalMl) && !localMlBroken;
    const chunkSize = geminiUnavailable
      ? useMlForChunk
        ? LOCAL_ML_CHUNK_SIZE
        : LOCAL_CHUNK_SIZE
      : GEMINI_CHUNK_SIZE;
    const chunk = candidatePosts.slice(cursor, cursor + chunkSize);
    cursor += chunk.length;
    let batchRecords: PostNerExtractionRecord[] | null = null;

    if (!geminiUnavailable) {
      try {
        const requestBody = {
          channelName: options.channelName,
          apiKey: storedGeminiKey || undefined,
          posts: chunk.map((c) => ({
            postKey: c.postKey,
            timestampMs: c.timestampMs,
            dateLabel: c.dateLabel,
            author: c.author,
            text: c.text,
          })),
        };

        let res: Response | null = null;
        if (!serverNerEndpointMissing) {
          res = await fetch("/api/gemini/ner", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: options.signal,
            body: JSON.stringify(requestBody),
          });

          // Behind Cloudflare Workers / proxies that block POST (405), try GET if payload fits in URL
          if (res.status === 405) {
            const encodedPayload = encodeURIComponent(JSON.stringify(requestBody));
            if (encodedPayload.length <= 5500) {
              const getRes = await fetch(`/api/gemini/ner?payload=${encodedPayload}`, {
                method: "GET",
                signal: options.signal,
              });
              const ctGet = getRes.headers.get("content-type") || "";
              if (getRes.ok && ctGet.includes("application/json")) {
                res = getRes;
              }
            }
          }
        }

        const ct = res ? res.headers.get("content-type") || "" : "";
        const isJsonResponse = ct.includes("application/json");

        if (res && res.ok && isJsonResponse) {
          const payload = await res.json();
          const extractions = Array.isArray(payload?.extractions) ? payload.extractions : [];
          batchRecords = mapGeminiExtractionsToRecords(chunk, extractions);
          usedGemini = true;
        } else if (
          serverNerEndpointMissing ||
          !res ||
          res.status === 400 ||
          res.status === 404 ||
          res.status === 405 ||
          res.status === 501 ||
          (res.ok && !isJsonResponse)
        ) {
          // Server endpoint missing or blocked on static Cloudflare Workers/Pages (405/404/HTML rewrite)
          if (res && (res.status === 404 || res.status === 405 || res.status === 501 || (res.ok && !isJsonResponse))) {
            serverNerEndpointMissing = true;
          }

          // If user explicitly provided a client-side Gemini API key, attempt direct Gemini REST fallback
          if (storedGeminiKey && (!res || res.status !== 400)) {
            const directExtractions = await callDirectGeminiNer(chunk, storedGeminiKey, options.signal);
            if (directExtractions) {
              batchRecords = mapGeminiExtractionsToRecords(chunk, directExtractions);
              usedGemini = true;
            } else {
              geminiUnavailable = true;
            }
          } else {
            // Switch cleanly to optimized local structured NLP without flagging HTTP 405/404 as failure
            geminiUnavailable = true;
          }
        } else {
          const errBody = await res.json().catch(() => ({}));
          progress.failedBatches += 1;
          progress.lastError = errBody?.error || `HTTP ${res.status}`;
        }
      } catch (err: any) {
        if (err?.name === "AbortError") {
          return {
            records: options.getLiveRecords
              ? options.getLiveRecords()
              : Array.from(existingMap.values()),
            progress,
            aborted: true,
          };
        }
        progress.failedBatches += 1;
        progress.lastError = err?.message || "Network error during extraction";
      }
    }

    if (!batchRecords) {
      if (options.useLocalMl && !localMlBroken) {
        try {
          const { provider, results } = await inferEntitiesWithMlWorker(
            chunk.map((c) => ({ postKey: c.postKey, text: c.text })),
            options.signal
          );
          const now = Date.now();
          batchRecords = chunk.map((item) => {
            const out = results.get(item.postKey);
            const spans = out?.spans || [];
            const { entities, relations } = extractNerSinglePostHybrid(
              item.postKey,
              item.timestampMs,
              item.text,
              spans,
              {
                author: item.author,
                forwardTarget: item.forwardTarget,
                contactName: item.contactName,
              }
            );
            return {
              id: `${channelId}::${item.postKey}`,
              channelId,
              postKey: item.postKey,
              timestampMs: item.timestampMs,
              extractorVersion: EXPLORER_NER_EXTRACTOR_VERSION,
              engine: "local" as const,
              localTier: "ml" as const,
              mlProvider: provider,
              mlModel: out?.mlModel || "gliner",
              mlPipelineVersion: EXPLORER_NER_ML_CJK_VERSION,
              entities,
              relations,
              updatedAt: now,
            };
          });
          usedLocalMl = true;
          usedLocal = true;
        } catch (mlErr: any) {
          if (mlErr?.name === "AbortError") {
            return {
              records: options.getLiveRecords
                ? options.getLiveRecords()
                : Array.from(existingMap.values()),
              progress,
              aborted: true,
            };
          }
          // Fall back gracefully to fast deterministic rules if WebGPU/WASM or model fetch fails
          localMlBroken = true;
          progress.lastError = mlErr?.message || "Local ML fallback to rules";
          if (options.onlyUpgradeRuleRecords) {
            progress.failedBatches += 1;
            break;
          }
        }
      }
      if (!batchRecords) {
        if (options.onlyUpgradeRuleRecords) {
          progress.failedBatches += 1;
          break;
        }
        batchRecords = extractNerBatchLocal(channelId, chunk);
        usedLocal = true;
      }
    }

    const activeRules = options.getEntityMergeRules?.() || options.entityMergeRules || [];
    if (activeRules.length > 0) {
      batchRecords = batchRecords.map((rec) => applyMergeRulesToRecord(rec, activeRules));
    }

    const liveSnapshot = options.getLiveRecords
      ? options.getLiveRecords()
      : Array.from(existingMap.values());
    const { mergedRecords, acceptedBatch } = mergeNerRecordBatch(liveSnapshot, batchRecords, {
      respectManualEdited: !options.forceReextract,
      protectedAfterMs: batchStartedAt,
    });

    for (const rec of acceptedBatch) {
      existingMap.set(rec.postKey, rec);
    }

    if (acceptedBatch.length > 0) {
      await saveChannelNerExtractions(acceptedBatch);
    }

    progress.done += chunk.length;
    progress.engine =
      usedGemini && usedLocal ? "mixed" : usedGemini ? "gemini" : "local";
    progress.localTier = usedLocalMl ? "ml" : usedLocal ? "rules" : null;

    options.onRecordsUpdated?.(mergedRecords);
    options.onProgress?.({ ...progress });

    // Yield briefly between local chunks so large batches keep UI responsive
    if (geminiUnavailable && cursor < candidatePosts.length) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }

  return {
    records: options.getLiveRecords
      ? options.getLiveRecords()
      : Array.from(existingMap.values()),
    progress,
    aborted: false,
  };
}

// ---------------------------------------------------------------------------
// Canonical Entity & Timestamped Relation Aggregation
// ---------------------------------------------------------------------------

function resolveRecordEngineSource(rec: PostNerExtractionRecord): EntityEngineSource {
  if (rec.engine === "gemini") {
    return { key: "gemini", engine: "gemini" };
  }
  if (rec.localTier === "ml") {
    const modelPart = rec.mlModel || "ml";
    const providerPart = rec.mlProvider || "";
    return {
      key: `local:ml:${modelPart}:${providerPart}`,
      engine: "local",
      localTier: "ml",
      mlModel: rec.mlModel,
      mlProvider: rec.mlProvider,
    };
  }
  return {
    key: "local:rules",
    engine: "local",
    localTier: "rules",
  };
}

function entityEngineSortRank(src: EntityEngineSource): number {
  if (src.engine === "manual") return 200;
  if (src.engine === "gemini") return 0;
  if (src.localTier === "ml") {
    const modelRank = src.mlModel === "cjk-bert" ? 10 : src.mlModel === "gliner" ? 20 : 30;
    const provRank = src.mlProvider === "webgpu" ? 1 : src.mlProvider === "wasm" ? 2 : 3;
    return modelRank + provRank;
  }
  return 100;
}

export function aggregateNerIndex(records: PostNerExtractionRecord[]): AggregatedNerIndex {
  const entityMap = new Map<string, AggregatedNerEntity>();
  const aliasSetMap = new Map<string, Set<string>>();
  const postKeySetMap = new Map<string, Set<string>>();
  const engineMapMap = new Map<string, Map<string, EntityEngineSource>>();
  const cooccurMap = new Map<string, Map<string, number>>();
  const relationMap = new Map<string, AggregatedNerRelation>();
  const relPostKeySetMap = new Map<string, Set<string>>();

  const classCounts = Object.fromEntries(
    NER_CLASSES.map((c) => [c.id, 0])
  ) as Record<NerClassId, number>;
  const relationClassCounts = Object.fromEntries(
    RELATION_CLASSES.map((r) => [r.id, 0])
  ) as Record<RelationClassId, number>;

  const enginesUsed = new Set<"gemini" | "local">();
  const localTiersUsed = new Set<"rules" | "ml">();
  let totalMentions = 0;

  const ensureEntity = (
    canonicalName: string,
    surfaceName: string,
    nerClass: NerClassId,
    postKey: string,
    timestampMs: number,
    quote: string,
    engineSource: EntityEngineSource,
    isManualEdited = false,
    extraAliases?: string[]
  ): AggregatedNerEntity => {
    const id = normalizeEntityKey(nerClass, canonicalName);
    let ent = entityMap.get(id);
    if (!ent) {
      ent = {
        id,
        canonicalName: canonicalName.trim(),
        nerClass,
        aliases: [],
        mentionCount: 0,
        firstSeenMs: timestampMs || 0,
        lastSeenMs: timestampMs || 0,
        postKeys: [],
        sampleQuotes: [],
        cooccurringIds: [],
        engines: [],
      };
      entityMap.set(id, ent);
      aliasSetMap.set(id, new Set());
      postKeySetMap.set(id, new Set());
      engineMapMap.set(id, new Map());
    }

    const aliases = aliasSetMap.get(id)!;
    if (surfaceName && surfaceName.trim() && surfaceName.trim() !== ent.canonicalName) {
      aliases.add(surfaceName.trim());
    }
    if (extraAliases && extraAliases.length > 0) {
      for (const a of extraAliases) {
        const cleanAlias = a?.trim();
        if (cleanAlias) aliases.add(cleanAlias);
      }
    }
    aliases.add(ent.canonicalName);

    const pkeys = postKeySetMap.get(id)!;
    const isNewPost = !pkeys.has(postKey);
    pkeys.add(postKey);

    const entEngineMap = engineMapMap.get(id)!;
    entEngineMap.set(engineSource.key, engineSource);
    if (isManualEdited) {
      entEngineMap.set("manual", { key: "manual", engine: "manual" });
    }

    ent.mentionCount += 1;
    totalMentions += 1;

    if (timestampMs > 0) {
      if (ent.firstSeenMs === 0 || timestampMs < ent.firstSeenMs) ent.firstSeenMs = timestampMs;
      if (timestampMs > ent.lastSeenMs) ent.lastSeenMs = timestampMs;
    }

    if (quote && (isNewPost || ent.sampleQuotes.length < 8)) {
      if (!ent.sampleQuotes.some((q) => q.postKey === postKey && q.quote === quote)) {
        ent.sampleQuotes.push({ postKey, timestampMs, quote });
      }
    }
    return ent;
  };

  for (const rec of records) {
    enginesUsed.add(rec.engine);
    if (rec.engine === "local") {
      localTiersUsed.add(rec.localTier === "ml" ? "ml" : "rules");
    }
    const recEngineSource = resolveRecordEngineSource(rec);
    const isManualEdited = Boolean(rec.manualEdited);
    const postEntityIds: string[] = [];

    for (const ent of rec.entities || []) {
      const agg = ensureEntity(
        ent.canonical || ent.name,
        ent.name,
        ent.nerClass,
        rec.postKey,
        rec.timestampMs,
        ent.quote,
        recEngineSource,
        isManualEdited,
        ent.aliases
      );
      if (!postEntityIds.includes(agg.id)) {
        postEntityIds.push(agg.id);
      }
    }

    // Track co-occurrences inside same post
    for (let i = 0; i < postEntityIds.length; i++) {
      for (let j = i + 1; j < postEntityIds.length; j++) {
        const a = postEntityIds[i];
        const b = postEntityIds[j];
        if (!cooccurMap.has(a)) cooccurMap.set(a, new Map());
        if (!cooccurMap.has(b)) cooccurMap.set(b, new Map());
        cooccurMap.get(a)!.set(b, (cooccurMap.get(a)!.get(b) || 0) + 1);
        cooccurMap.get(b)!.set(a, (cooccurMap.get(b)!.get(a) || 0) + 1);
      }
    }

    for (const rel of rec.relations || []) {
      const subjEnt = ensureEntity(
        rel.subject,
        rel.subject,
        rel.subjectClass,
        rec.postKey,
        rec.timestampMs,
        rel.quote,
        recEngineSource,
        isManualEdited
      );
      const objEnt = ensureEntity(
        rel.object,
        rel.object,
        rel.objectClass,
        rec.postKey,
        rec.timestampMs,
        rel.quote,
        recEngineSource,
        isManualEdited
      );

      const pairKey = buildNerRelationKey(subjEnt.id, rel.relationClass, objEnt.id);

      let aggRel = relationMap.get(pairKey);
      if (!aggRel) {
        aggRel = {
          id: pairKey,
          subjectId: subjEnt.id,
          subjectName: subjEnt.canonicalName,
          subjectClass: subjEnt.nerClass,
          relationClass: rel.relationClass,
          objectId: objEnt.id,
          objectName: objEnt.canonicalName,
          objectClass: objEnt.nerClass,
          occurrences: [],
          earliestTimestampMs: rec.timestampMs || 0,
          latestTimestampMs: rec.timestampMs || 0,
          postKeys: [],
        };
        relationMap.set(pairKey, aggRel);
        relPostKeySetMap.set(pairKey, new Set());
      }

      const duplicateOcc = aggRel.occurrences.some(
        (o) => o.postKey === rec.postKey && o.evidenceQuote === rel.quote
      );
      if (!duplicateOcc) {
        aggRel.occurrences.push({
          postKey: rec.postKey,
          timestampMs: rec.timestampMs,
          evidenceQuote: rel.quote,
          confidence: rel.confidence,
          engine: rec.engine,
        });
      }

      relPostKeySetMap.get(pairKey)!.add(rec.postKey);
      if (rec.timestampMs > 0) {
        if (aggRel.earliestTimestampMs === 0 || rec.timestampMs < aggRel.earliestTimestampMs) {
          aggRel.earliestTimestampMs = rec.timestampMs;
        }
        if (rec.timestampMs > aggRel.latestTimestampMs) {
          aggRel.latestTimestampMs = rec.timestampMs;
        }
      }
    }
  }

  const entities: AggregatedNerEntity[] = Array.from(entityMap.values()).map((ent) => {
    ent.aliases = Array.from(aliasSetMap.get(ent.id) || []);
    ent.postKeys = Array.from(postKeySetMap.get(ent.id) || []);
    ent.engines = Array.from(engineMapMap.get(ent.id)?.values() || []).sort(
      (a, b) => entityEngineSortRank(a) - entityEngineSortRank(b)
    );
    ent.sampleQuotes.sort((a, b) => b.timestampMs - a.timestampMs);
    const coMap = cooccurMap.get(ent.id);
    if (coMap) {
      ent.cooccurringIds = Array.from(coMap.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 8)
        .map(([k]) => k);
    }
    classCounts[ent.nerClass] = (classCounts[ent.nerClass] || 0) + 1;
    return ent;
  });

  entities.sort((a, b) => b.mentionCount - a.mentionCount || b.lastSeenMs - a.lastSeenMs);

  const relations: AggregatedNerRelation[] = Array.from(relationMap.values()).map((rel) => {
    rel.occurrences.sort((a, b) => b.timestampMs - a.timestampMs);
    rel.postKeys = Array.from(relPostKeySetMap.get(rel.id) || []);
    relationClassCounts[rel.relationClass] = (relationClassCounts[rel.relationClass] || 0) + 1;
    return rel;
  });

  relations.sort(
    (a, b) =>
      b.latestTimestampMs - a.latestTimestampMs ||
      b.occurrences.length - a.occurrences.length
  );

  return {
    entities,
    relations,
    entityById: entityMap,
    relationById: relationMap,
    classCounts,
    relationClassCounts,
    totalMentions,
    postsAnalyzed: records.length,
    enginesUsed,
    localTiersUsed,
  };
}

// ---------------------------------------------------------------------------
// Safe Post HTML Quote / Entity Highlighter
// ---------------------------------------------------------------------------

/**
 * Safely highlights matched terms or quote fragments inside already-sanitized
 * HTML text nodes without corrupting HTML tags or link attributes.
 */
export function highlightNerTextInHtml(
  sanitizedHtml: string,
  terms: string[]
): string {
  if (!sanitizedHtml || !Array.isArray(terms) || terms.length === 0) {
    return sanitizedHtml;
  }

  const cleanTerms = Array.from(
    new Set(
      terms
        .map((t) => String(t || "").trim())
        .filter((t) => t.length >= 2)
    )
  ).sort((a, b) => b.length - a.length);

  if (cleanTerms.length === 0) return sanitizedHtml;

  const pattern = new RegExp(
    `(${cleanTerms.slice(0, 10).map((t) => escapeRegExp(t)).join("|")})`,
    "gi"
  );

  // Split around HTML tags so replacements only touch visible text segments
  const tokens = sanitizedHtml.split(/(<[^>]+>)/g);
  return tokens
    .map((token) => {
      if (!token || token.startsWith("<")) return token;
      return token.replace(
        pattern,
        '<mark class="explorer-ner-highlight bg-amber-200/80 dark:bg-amber-500/35 text-gray-900 dark:text-amber-100 rounded px-0.5 font-semibold">$1</mark>'
      );
    })
    .join("");
}

// ---------------------------------------------------------------------------
// Manual Curation Mutations (Persistent Overrides on PostNerExtractionRecord)
// ---------------------------------------------------------------------------

export interface ManualNerMutationResult {
  nextRecords: PostNerExtractionRecord[];
  changedRecords: PostNerExtractionRecord[];
  nextEntityId?: string;
  nextRelationId?: string;
}

function dedupeRecordEntities(entities: ExtractedPostEntity[]): ExtractedPostEntity[] {
  const byKey = new Map<string, ExtractedPostEntity>();
  const aliasSets = new Map<string, Set<string>>();

  for (const ent of entities) {
    const canonical = (ent.canonical || ent.name || "").trim();
    const name = (ent.name || canonical).trim();
    if (!canonical || !name) continue;
    const key = normalizeEntityKey(ent.nerClass, canonical);

    let aset = aliasSets.get(key);
    if (!aset) {
      aset = new Set<string>();
      aliasSets.set(key, aset);
    }
    if (name !== canonical) aset.add(name);
    for (const extra of ent.aliases || []) {
      const t = extra?.trim();
      if (t && t !== canonical) aset.add(t);
    }

    const existing = byKey.get(key);
    if (!existing) {
      byKey.set(key, {
        name,
        canonical,
        nerClass: ent.nerClass,
        quote: ent.quote || "",
      });
    } else {
      if (existing.name !== canonical && name === canonical) {
        existing.name = name;
      }
      if (!existing.quote && ent.quote) {
        existing.quote = ent.quote;
      }
    }
  }

  const out: ExtractedPostEntity[] = [];
  for (const [key, ent] of byKey.entries()) {
    const extras = Array.from(aliasSets.get(key) || []);
    if (extras.length > 0) {
      ent.aliases = extras;
    }
    out.push(ent);
  }
  return out;
}

function dedupeRecordRelations(
  relations: ExtractedPostRelation[],
  dedupeByTriple = false
): ExtractedPostRelation[] {
  const byKey = new Map<string, ExtractedPostRelation>();
  for (const rel of relations) {
    const subj = rel.subject.trim();
    const obj = rel.object.trim();
    if (!subj || !obj) continue;
    const subjId = normalizeEntityKey(rel.subjectClass, subj);
    const objId = normalizeEntityKey(rel.objectClass, obj);
    if (subjId === objId) continue;
    const tripleKey = buildNerRelationKey(subjId, rel.relationClass, objId);
    const exactKey = dedupeByTriple
      ? tripleKey
      : `${tripleKey}|${(rel.quote || "").trim()}`;
    const candidate: ExtractedPostRelation = {
      subject: subj,
      subjectClass: rel.subjectClass,
      relationClass: rel.relationClass,
      object: obj,
      objectClass: rel.objectClass,
      quote: rel.quote || "",
      confidence: typeof rel.confidence === "number" ? rel.confidence : 1,
    };
    const existing = byKey.get(exactKey);
    if (!existing) {
      byKey.set(exactKey, candidate);
    } else {
      if (!existing.quote && candidate.quote) {
        existing.quote = candidate.quote;
      }
      if (candidate.confidence > existing.confidence) {
        existing.confidence = candidate.confidence;
      }
    }
  }
  return Array.from(byKey.values());
}

export interface EntityMergeRelationImpactItem {
  relationId: string;
  subjectName: string;
  subjectClass: NerClassId;
  relationClass: RelationClassId;
  objectName: string;
  objectClass: NerClassId;
  targetSubjectName: string;
  targetObjectName: string;
  action: "relink" | "consolidate" | "remove_self_loop";
  occurrencesCount: number;
  postsCount: number;
}

export interface EntityMergePreview {
  targetEntityId: string;
  sourceEntityIds: string[];
  affectedPostsCount: number;
  relinkedCount: number;
  consolidatedCount: number;
  removedSelfLoopCount: number;
  impacts: EntityMergeRelationImpactItem[];
}

export function previewEntityMerge(
  records: PostNerExtractionRecord[],
  params: {
    sourceEntityIds: string[];
    targetCanonicalName: string;
    targetNerClass: NerClassId;
  }
): EntityMergePreview {
  const cleanTargetName = params.targetCanonicalName.trim();
  const targetEntityId = cleanTargetName
    ? normalizeEntityKey(params.targetNerClass, cleanTargetName)
    : "";
  const sourceSet = new Set(
    params.sourceEntityIds.filter((id) => Boolean(id) && id !== targetEntityId)
  );

  if (!cleanTargetName || sourceSet.size === 0) {
    return {
      targetEntityId,
      sourceEntityIds: [],
      affectedPostsCount: 0,
      relinkedCount: 0,
      consolidatedCount: 0,
      removedSelfLoopCount: 0,
      impacts: [],
    };
  }

  let affectedPostsCount = 0;
  for (const rec of records) {
    const hasSrcEnt = (rec.entities || []).some((e) =>
      sourceSet.has(normalizeEntityKey(e.nerClass, e.canonical || e.name))
    );
    const hasSrcRel = (rec.relations || []).some(
      (r) =>
        sourceSet.has(normalizeEntityKey(r.subjectClass, r.subject)) ||
        sourceSet.has(normalizeEntityKey(r.objectClass, r.object))
    );
    if (hasSrcEnt || hasSrcRel) affectedPostsCount += 1;
  }

  const index = aggregateNerIndex(records);
  const existingNonMovedRelIds = new Set<string>();
  const movedCandidates: AggregatedNerRelation[] = [];

  for (const rel of index.relations) {
    const touchesSource =
      sourceSet.has(rel.subjectId) || sourceSet.has(rel.objectId);
    if (touchesSource) {
      movedCandidates.push(rel);
    } else {
      existingNonMovedRelIds.add(rel.id);
    }
  }

  const seenMovedTargetRelIds = new Set<string>();
  const impacts: EntityMergeRelationImpactItem[] = [];
  let relinkedCount = 0;
  let consolidatedCount = 0;
  let removedSelfLoopCount = 0;

  for (const rel of movedCandidates) {
    const subjReplaced = sourceSet.has(rel.subjectId);
    const objReplaced = sourceSet.has(rel.objectId);
    const nextSubjId = subjReplaced ? targetEntityId : rel.subjectId;
    const nextObjId = objReplaced ? targetEntityId : rel.objectId;
    const targetSubjectName = subjReplaced ? cleanTargetName : rel.subjectName;
    const targetObjectName = objReplaced ? cleanTargetName : rel.objectName;

    let action: "relink" | "consolidate" | "remove_self_loop";
    if (nextSubjId === nextObjId) {
      action = "remove_self_loop";
      removedSelfLoopCount += 1;
    } else {
      const nextRelId = buildNerRelationKey(
        nextSubjId,
        rel.relationClass,
        nextObjId
      );
      if (
        existingNonMovedRelIds.has(nextRelId) ||
        seenMovedTargetRelIds.has(nextRelId)
      ) {
        action = "consolidate";
        consolidatedCount += 1;
      } else {
        action = "relink";
        relinkedCount += 1;
      }
      seenMovedTargetRelIds.add(nextRelId);
    }

    impacts.push({
      relationId: rel.id,
      subjectName: rel.subjectName,
      subjectClass: rel.subjectClass,
      relationClass: rel.relationClass,
      objectName: rel.objectName,
      objectClass: rel.objectClass,
      targetSubjectName,
      targetObjectName,
      action,
      occurrencesCount: rel.occurrences.length,
      postsCount: rel.postKeys.length,
    });
  }

  return {
    targetEntityId,
    sourceEntityIds: Array.from(sourceSet),
    affectedPostsCount,
    relinkedCount,
    consolidatedCount,
    removedSelfLoopCount,
    impacts,
  };
}

export function applyManualEntityMerge(
  records: PostNerExtractionRecord[],
  params: {
    sourceEntityIds: string[];
    targetCanonicalName: string;
    targetNerClass: NerClassId;
    preserveAliases?: boolean;
  }
): ManualNerMutationResult {
  const cleanTargetName = params.targetCanonicalName.trim();
  if (!cleanTargetName || !params.sourceEntityIds.length) {
    return { nextRecords: records, changedRecords: [] };
  }

  const targetEntityId = normalizeEntityKey(params.targetNerClass, cleanTargetName);
  const sourceSet = new Set(
    params.sourceEntityIds.filter((id) => Boolean(id) && id !== targetEntityId)
  );
  if (sourceSet.size === 0) {
    return {
      nextRecords: records,
      changedRecords: [],
      nextEntityId: targetEntityId,
    };
  }

  const preserveAliases = params.preserveAliases !== false;
  const now = Date.now();
  const changedRecords: PostNerExtractionRecord[] = [];

  const nextRecords = records.map((rec) => {
    let touched = false;

    const mappedEntities = (rec.entities || []).map((ent) => {
      const entId = normalizeEntityKey(ent.nerClass, ent.canonical || ent.name);
      if (!sourceSet.has(entId)) return ent;
      touched = true;
      const mergedAliases = preserveAliases
        ? Array.from(
            new Set(
              [ent.name, ent.canonical, ...(ent.aliases || [])]
                .map((s) => s?.trim())
                .filter((s): s is string => Boolean(s) && s !== cleanTargetName)
            )
          )
        : undefined;
      return {
        name: preserveAliases && ent.name.trim() ? ent.name.trim() : cleanTargetName,
        canonical: cleanTargetName,
        nerClass: params.targetNerClass,
        quote: ent.quote,
        aliases: mergedAliases && mergedAliases.length > 0 ? mergedAliases : undefined,
      };
    });

    const mappedRelations = (rec.relations || []).map((rel) => {
      const subjId = normalizeEntityKey(rel.subjectClass, rel.subject);
      const objId = normalizeEntityKey(rel.objectClass, rel.object);
      const subjHit = sourceSet.has(subjId);
      const objHit = sourceSet.has(objId);
      if (!subjHit && !objHit) return rel;
      touched = true;
      return {
        ...rel,
        subject: subjHit ? cleanTargetName : rel.subject,
        subjectClass: subjHit ? params.targetNerClass : rel.subjectClass,
        object: objHit ? cleanTargetName : rel.object,
        objectClass: objHit ? params.targetNerClass : rel.objectClass,
      };
    });

    if (!touched) return rec;

    const updated: PostNerExtractionRecord = {
      ...rec,
      entities: dedupeRecordEntities(mappedEntities),
      relations: dedupeRecordRelations(mappedRelations, true),
      manualEdited: true,
      manualEditedAt: now,
      updatedAt: now,
    };
    changedRecords.push(updated);
    return updated;
  });

  return { nextRecords, changedRecords, nextEntityId: targetEntityId };
}

export function applyManualEntityUpdate(
  records: PostNerExtractionRecord[],
  params: {
    targetEntityId: string;
    newCanonicalName: string;
    newNerClass: NerClassId;
    preserveAliases?: boolean;
  }
): ManualNerMutationResult {
  const cleanName = params.newCanonicalName.trim();
  if (!cleanName || !params.targetEntityId) {
    return { nextRecords: records, changedRecords: [], nextEntityId: params.targetEntityId };
  }

  const nextEntityId = normalizeEntityKey(params.newNerClass, cleanName);
  const preserveAliases = params.preserveAliases !== false;
  const now = Date.now();
  const changedRecords: PostNerExtractionRecord[] = [];

  const nextRecords = records.map((rec) => {
    let touched = false;

    const mappedEntities = (rec.entities || []).map((ent) => {
      const entId = normalizeEntityKey(ent.nerClass, ent.canonical || ent.name);
      if (entId !== params.targetEntityId) return ent;
      touched = true;
      const mergedAliases = preserveAliases
        ? Array.from(
            new Set(
              [ent.name, ent.canonical, ...(ent.aliases || [])]
                .map((s) => s?.trim())
                .filter((s): s is string => Boolean(s) && s !== cleanName)
            )
          )
        : undefined;
      return {
        name: preserveAliases && ent.name.trim() ? ent.name.trim() : cleanName,
        canonical: cleanName,
        nerClass: params.newNerClass,
        quote: ent.quote,
        aliases: mergedAliases && mergedAliases.length > 0 ? mergedAliases : undefined,
      };
    });

    const mappedRelations = (rec.relations || []).map((rel) => {
      const subjId = normalizeEntityKey(rel.subjectClass, rel.subject);
      const objId = normalizeEntityKey(rel.objectClass, rel.object);
      if (subjId !== params.targetEntityId && objId !== params.targetEntityId) {
        return rel;
      }
      touched = true;
      return {
        ...rel,
        subject: subjId === params.targetEntityId ? cleanName : rel.subject,
        subjectClass: subjId === params.targetEntityId ? params.newNerClass : rel.subjectClass,
        object: objId === params.targetEntityId ? cleanName : rel.object,
        objectClass: objId === params.targetEntityId ? params.newNerClass : rel.objectClass,
      };
    });

    if (!touched) return rec;

    const updated: PostNerExtractionRecord = {
      ...rec,
      entities: dedupeRecordEntities(mappedEntities),
      relations: dedupeRecordRelations(mappedRelations, true),
      manualEdited: true,
      manualEditedAt: now,
      updatedAt: now,
    };
    changedRecords.push(updated);
    return updated;
  });

  return { nextRecords, changedRecords, nextEntityId };
}

export function applyManualEntityDelete(
  records: PostNerExtractionRecord[],
  targetEntityId: string
): ManualNerMutationResult {
  if (!targetEntityId) {
    return { nextRecords: records, changedRecords: [] };
  }
  const now = Date.now();
  const changedRecords: PostNerExtractionRecord[] = [];

  const nextRecords = records.map((rec) => {
    const filteredEntities = (rec.entities || []).filter(
      (ent) => normalizeEntityKey(ent.nerClass, ent.canonical || ent.name) !== targetEntityId
    );
    const filteredRelations = (rec.relations || []).filter((rel) => {
      const subjId = normalizeEntityKey(rel.subjectClass, rel.subject);
      const objId = normalizeEntityKey(rel.objectClass, rel.object);
      return subjId !== targetEntityId && objId !== targetEntityId;
    });

    if (
      filteredEntities.length === (rec.entities || []).length &&
      filteredRelations.length === (rec.relations || []).length
    ) {
      return rec;
    }

    const updated: PostNerExtractionRecord = {
      ...rec,
      entities: filteredEntities,
      relations: filteredRelations,
      manualEdited: true,
      manualEditedAt: now,
      updatedAt: now,
    };
    changedRecords.push(updated);
    return updated;
  });

  return { nextRecords, changedRecords };
}

export function applyManualEntityCreate(
  records: PostNerExtractionRecord[],
  params: {
    channelId: string;
    postKey: string;
    timestampMs: number;
    name: string;
    nerClass: NerClassId;
    quote?: string;
  }
): ManualNerMutationResult {
  const cleanName = params.name.trim();
  const cleanChannelId = normalizeNerChannelKey(params.channelId);
  if (!cleanName || !cleanChannelId || !params.postKey) {
    return { nextRecords: records, changedRecords: [] };
  }

  const now = Date.now();
  const nextEntityId = normalizeEntityKey(params.nerClass, cleanName);
  const quote = (params.quote || cleanName).trim().slice(0, 220);
  let foundRecord = false;
  const changedRecords: PostNerExtractionRecord[] = [];

  const nextRecords = records.map((rec) => {
    if (rec.channelId !== cleanChannelId || rec.postKey !== params.postKey) {
      return rec;
    }
    foundRecord = true;
    const updated: PostNerExtractionRecord = {
      ...rec,
      entities: dedupeRecordEntities([
        ...(rec.entities || []),
        {
          name: cleanName,
          canonical: cleanName,
          nerClass: params.nerClass,
          quote,
        },
      ]),
      manualEdited: true,
      manualEditedAt: now,
      updatedAt: now,
    };
    changedRecords.push(updated);
    return updated;
  });

  if (!foundRecord) {
    const created: PostNerExtractionRecord = {
      id: `${cleanChannelId}::${params.postKey}`,
      channelId: cleanChannelId,
      postKey: params.postKey,
      timestampMs: params.timestampMs || 0,
      extractorVersion: EXPLORER_NER_EXTRACTOR_VERSION,
      engine: "local",
      localTier: "rules",
      manualEdited: true,
      manualEditedAt: now,
      entities: [
        {
          name: cleanName,
          canonical: cleanName,
          nerClass: params.nerClass,
          quote,
        },
      ],
      relations: [],
      updatedAt: now,
    };
    nextRecords.push(created);
    changedRecords.push(created);
  }

  return { nextRecords, changedRecords, nextEntityId };
}

export function applyManualRelationUpdate(
  records: PostNerExtractionRecord[],
  params: {
    targetRelationId: string;
    newSubjectName: string;
    newSubjectClass: NerClassId;
    newRelationClass: RelationClassId;
    newObjectName: string;
    newObjectClass: NerClassId;
    newQuote?: string;
    onlyPostKey?: string;
    targetOccurrenceQuote?: string;
  }
): ManualNerMutationResult {
  const subjClean = params.newSubjectName.trim();
  const objClean = params.newObjectName.trim();
  if (!subjClean || !objClean || !params.targetRelationId) {
    return { nextRecords: records, changedRecords: [], nextRelationId: params.targetRelationId };
  }

  const newSubjId = normalizeEntityKey(params.newSubjectClass, subjClean);
  const newObjId = normalizeEntityKey(params.newObjectClass, objClean);
  if (newSubjId === newObjId) {
    return { nextRecords: records, changedRecords: [], nextRelationId: params.targetRelationId };
  }

  const nextRelationId = buildNerRelationKey(newSubjId, params.newRelationClass, newObjId);
  const now = Date.now();
  const changedRecords: PostNerExtractionRecord[] = [];

  const nextRecords = records.map((rec) => {
    if (params.onlyPostKey && rec.postKey !== params.onlyPostKey) {
      return rec;
    }

    let touched = false;
    const mappedRelations = (rec.relations || []).map((rel) => {
      const subjId = normalizeEntityKey(rel.subjectClass, rel.subject);
      const objId = normalizeEntityKey(rel.objectClass, rel.object);
      const pairKey = buildNerRelationKey(subjId, rel.relationClass, objId);
      if (pairKey !== params.targetRelationId) return rel;
      if (
        params.onlyPostKey &&
        params.targetOccurrenceQuote !== undefined &&
        rel.quote !== params.targetOccurrenceQuote
      ) {
        return rel;
      }
      touched = true;
      return {
        subject: subjClean,
        subjectClass: params.newSubjectClass,
        relationClass: params.newRelationClass,
        object: objClean,
        objectClass: params.newObjectClass,
        quote: params.newQuote !== undefined ? params.newQuote.trim() : rel.quote,
        confidence: 1,
      };
    });

    if (!touched) return rec;

    const firstMatchedQuote =
      mappedRelations.find((r) => {
        const sId = normalizeEntityKey(r.subjectClass, r.subject);
        const oId = normalizeEntityKey(r.objectClass, r.object);
        return buildNerRelationKey(sId, r.relationClass, oId) === nextRelationId;
      })?.quote || "";

    const updated: PostNerExtractionRecord = {
      ...rec,
      entities: dedupeRecordEntities([
        ...(rec.entities || []),
        {
          name: subjClean,
          canonical: subjClean,
          nerClass: params.newSubjectClass,
          quote: firstMatchedQuote || subjClean,
        },
        {
          name: objClean,
          canonical: objClean,
          nerClass: params.newObjectClass,
          quote: firstMatchedQuote || objClean,
        },
      ]),
      relations: dedupeRecordRelations(mappedRelations),
      manualEdited: true,
      manualEditedAt: now,
      updatedAt: now,
    };
    changedRecords.push(updated);
    return updated;
  });

  return { nextRecords, changedRecords, nextRelationId };
}

export function applyManualRelationDelete(
  records: PostNerExtractionRecord[],
  params: {
    targetRelationId: string;
    onlyPostKey?: string;
    targetOccurrenceQuote?: string;
  }
): ManualNerMutationResult {
  if (!params.targetRelationId) {
    return { nextRecords: records, changedRecords: [] };
  }
  const now = Date.now();
  const changedRecords: PostNerExtractionRecord[] = [];

  const nextRecords = records.map((rec) => {
    if (params.onlyPostKey && rec.postKey !== params.onlyPostKey) {
      return rec;
    }

    const filteredRelations = (rec.relations || []).filter((rel) => {
      const subjId = normalizeEntityKey(rel.subjectClass, rel.subject);
      const objId = normalizeEntityKey(rel.objectClass, rel.object);
      const pairKey = buildNerRelationKey(subjId, rel.relationClass, objId);
      if (pairKey !== params.targetRelationId) return true;
      if (
        params.onlyPostKey &&
        params.targetOccurrenceQuote !== undefined &&
        rel.quote !== params.targetOccurrenceQuote
      ) {
        return true;
      }
      return false;
    });

    if (filteredRelations.length === (rec.relations || []).length) {
      return rec;
    }

    const updated: PostNerExtractionRecord = {
      ...rec,
      relations: filteredRelations,
      manualEdited: true,
      manualEditedAt: now,
      updatedAt: now,
    };
    changedRecords.push(updated);
    return updated;
  });

  return { nextRecords, changedRecords };
}

export function applyManualRelationCreate(
  records: PostNerExtractionRecord[],
  params: {
    channelId: string;
    postKey: string;
    timestampMs: number;
    subjectName: string;
    subjectClass: NerClassId;
    relationClass: RelationClassId;
    objectName: string;
    objectClass: NerClassId;
    evidenceQuote?: string;
  }
): ManualNerMutationResult {
  const subjClean = params.subjectName.trim();
  const objClean = params.objectName.trim();
  const cleanChannelId = normalizeNerChannelKey(params.channelId);
  if (!subjClean || !objClean || !cleanChannelId || !params.postKey) {
    return { nextRecords: records, changedRecords: [] };
  }

  const subjId = normalizeEntityKey(params.subjectClass, subjClean);
  const objId = normalizeEntityKey(params.objectClass, objClean);
  if (subjId === objId) {
    return { nextRecords: records, changedRecords: [] };
  }

  const nextRelationId = buildNerRelationKey(subjId, params.relationClass, objId);
  const quote = (params.evidenceQuote || `${subjClean} — ${objClean}`).trim().slice(0, 220);
  const now = Date.now();
  let foundRecord = false;
  const changedRecords: PostNerExtractionRecord[] = [];

  const nextRecords = records.map((rec) => {
    if (rec.channelId !== cleanChannelId || rec.postKey !== params.postKey) {
      return rec;
    }
    foundRecord = true;
    const updated: PostNerExtractionRecord = {
      ...rec,
      entities: dedupeRecordEntities([
        ...(rec.entities || []),
        { name: subjClean, canonical: subjClean, nerClass: params.subjectClass, quote },
        { name: objClean, canonical: objClean, nerClass: params.objectClass, quote },
      ]),
      relations: dedupeRecordRelations([
        ...(rec.relations || []),
        {
          subject: subjClean,
          subjectClass: params.subjectClass,
          relationClass: params.relationClass,
          object: objClean,
          objectClass: params.objectClass,
          quote,
          confidence: 1,
        },
      ]),
      manualEdited: true,
      manualEditedAt: now,
      updatedAt: now,
    };
    changedRecords.push(updated);
    return updated;
  });

  if (!foundRecord) {
    const created: PostNerExtractionRecord = {
      id: `${cleanChannelId}::${params.postKey}`,
      channelId: cleanChannelId,
      postKey: params.postKey,
      timestampMs: params.timestampMs || 0,
      extractorVersion: EXPLORER_NER_EXTRACTOR_VERSION,
      engine: "local",
      localTier: "rules",
      manualEdited: true,
      manualEditedAt: now,
      entities: [
        { name: subjClean, canonical: subjClean, nerClass: params.subjectClass, quote },
        { name: objClean, canonical: objClean, nerClass: params.objectClass, quote },
      ],
      relations: [
        {
          subject: subjClean,
          subjectClass: params.subjectClass,
          relationClass: params.relationClass,
          object: objClean,
          objectClass: params.objectClass,
          quote,
          confidence: 1,
        },
      ],
      updatedAt: now,
    };
    nextRecords.push(created);
    changedRecords.push(created);
  }

  return { nextRecords, changedRecords, nextRelationId };
}

// ---------------------------------------------------------------------------
// Channel Entity Merge Rules (Applied Automatically to Future/Re-extracted Posts)
// ---------------------------------------------------------------------------

export function upsertChannelEntityMergeRules(
  existingRules: ChannelEntityMergeRule[],
  params: {
    channelId: string;
    sourceEntityIds: string[];
    targetCanonicalName: string;
    targetNerClass: NerClassId;
    preserveAliases?: boolean;
  }
): {
  nextRules: ChannelEntityMergeRule[];
  changedRules: ChannelEntityMergeRule[];
  deletedRuleIds: string[];
} {
  const channelId = normalizeNerChannelKey(params.channelId);
  const cleanTargetName = params.targetCanonicalName.trim();
  if (!channelId || !cleanTargetName || !params.sourceEntityIds.length) {
    return { nextRules: existingRules, changedRules: [], deletedRuleIds: [] };
  }

  const targetEntityId = normalizeEntityKey(params.targetNerClass, cleanTargetName);
  const sourceSet = new Set(
    params.sourceEntityIds.filter((id) => Boolean(id) && id !== targetEntityId)
  );
  if (sourceSet.size === 0) {
    return { nextRules: existingRules, changedRules: [], deletedRuleIds: [] };
  }

  const preserveAliases = params.preserveAliases !== false;
  const now = Date.now();
  const byId = new Map<string, ChannelEntityMergeRule>();
  for (const r of existingRules) {
    if (r && r.id) byId.set(r.id, { ...r });
  }

  const changedRules: ChannelEntityMergeRule[] = [];
  const deletedRuleIds: string[] = [];

  // Re-point any existing transitive rules whose target was one of the merged sources
  for (const rule of byId.values()) {
    if (rule.channelId !== channelId) continue;
    if (sourceSet.has(rule.targetEntityId)) {
      if (rule.sourceEntityId === targetEntityId) {
        byId.delete(rule.id);
        deletedRuleIds.push(rule.id);
      } else {
        rule.targetEntityId = targetEntityId;
        rule.targetCanonicalName = cleanTargetName;
        rule.targetNerClass = params.targetNerClass;
        rule.preserveAliases = rule.preserveAliases || preserveAliases;
        rule.updatedAt = now;
        changedRules.push(rule);
      }
    }
  }

  // Upsert direct rules for each merged source entity (removing any inverse self-cycle)
  const targetRuleId = `${channelId}::${targetEntityId}`;
  if (byId.has(targetRuleId)) {
    byId.delete(targetRuleId);
    deletedRuleIds.push(targetRuleId);
  }

  for (const srcId of sourceSet) {
    const id = `${channelId}::${srcId}`;
    const rule: ChannelEntityMergeRule = {
      id,
      channelId,
      sourceEntityId: srcId,
      targetEntityId,
      targetCanonicalName: cleanTargetName,
      targetNerClass: params.targetNerClass,
      preserveAliases,
      updatedAt: now,
    };
    byId.set(id, rule);
    changedRules.push(rule);
  }

  return {
    nextRules: Array.from(byId.values()),
    changedRules,
    deletedRuleIds,
  };
}

export function applyMergeRulesToRecord(
  rec: PostNerExtractionRecord,
  rules: ChannelEntityMergeRule[]
): PostNerExtractionRecord {
  if (!rec || !rules.length) return rec;
  const ruleMap = new Map<string, ChannelEntityMergeRule>();
  for (const r of rules) {
    if (r.channelId === rec.channelId && r.sourceEntityId !== r.targetEntityId) {
      ruleMap.set(r.sourceEntityId, r);
    }
  }
  if (ruleMap.size === 0) return rec;

  const resolveRule = (entityId: string): ChannelEntityMergeRule | null => {
    let curId = entityId;
    let resolved: ChannelEntityMergeRule | null = null;
    const visited = new Set<string>();
    for (let hop = 0; hop < 8; hop++) {
      if (visited.has(curId)) break;
      visited.add(curId);
      const next = ruleMap.get(curId);
      if (!next) break;
      resolved = next;
      curId = next.targetEntityId;
    }
    return resolved;
  };

  let touched = false;

  const mappedEntities = (rec.entities || []).map((ent) => {
    const entId = normalizeEntityKey(ent.nerClass, ent.canonical || ent.name);
    const rule = resolveRule(entId);
    if (!rule) return ent;
    touched = true;
    const mergedAliases = rule.preserveAliases
      ? Array.from(
          new Set(
            [ent.name, ent.canonical, ...(ent.aliases || [])]
              .map((s) => s?.trim())
              .filter((s): s is string => Boolean(s) && s !== rule.targetCanonicalName)
          )
        )
      : undefined;
    return {
      name:
        rule.preserveAliases && ent.name.trim()
          ? ent.name.trim()
          : rule.targetCanonicalName,
      canonical: rule.targetCanonicalName,
      nerClass: rule.targetNerClass,
      quote: ent.quote,
      aliases:
        mergedAliases && mergedAliases.length > 0 ? mergedAliases : undefined,
    };
  });

  const mappedRelations = (rec.relations || []).map((rel) => {
    const subjId = normalizeEntityKey(rel.subjectClass, rel.subject);
    const objId = normalizeEntityKey(rel.objectClass, rel.object);
    const subjRule = resolveRule(subjId);
    const objRule = resolveRule(objId);
    if (!subjRule && !objRule) return rel;
    touched = true;
    return {
      ...rel,
      subject: subjRule ? subjRule.targetCanonicalName : rel.subject,
      subjectClass: subjRule ? subjRule.targetNerClass : rel.subjectClass,
      object: objRule ? objRule.targetCanonicalName : rel.object,
      objectClass: objRule ? objRule.targetNerClass : rel.objectClass,
    };
  });

  if (!touched) return rec;

  return {
    ...rec,
    entities: dedupeRecordEntities(mappedEntities),
    relations: dedupeRecordRelations(mappedRelations, true),
  };
}

export function applyMergeRulesToRecords(
  records: PostNerExtractionRecord[],
  rules: ChannelEntityMergeRule[]
): PostNerExtractionRecord[] {
  if (!rules.length) return records;
  return records.map((rec) => applyMergeRulesToRecord(rec, rules));
}
