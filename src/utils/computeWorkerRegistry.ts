/**
 * Central Registry & Lifecycle Manager for Browser-Side Compute Workers & Local ML Models
 *
 * Tracks all heavy off-main-thread Web Workers across Channel, Explorer, Listen, and Types:
 *  1. ner-ml             (Explorer)         - nerInference.worker.ts (CJK BERT + GLiNER ONNX)
 *  2. hots-embed         (Listen, Explorer) - hotsEmbed.worker.ts (MiniLM-L12-v2 ONNX)
 *  3. visual-embed       (Channel)          - visualEmbed.worker.ts (Vision CLIP ONNX)
 *  4. hots-compute       (Listen)           - hots.worker.ts (Hots TF-IDF / Vector Clustering)
 *  5. channel-similarity (Explorer, Types)  - channelSimilarity.worker.ts (Sharded Similarity Index)
 *  6. explorer-briefing  (Explorer)         - briefing.worker.ts (Neural LexRank / MMR Synthesis)
 *  7. ner-graph-layout   (Explorer)         - nerGraphLayout.worker.ts (Force-Directed Graph Solver)
 *
 * All metrics are strictly real runtime state reported by each worker client.
 * Stopping/unloading a worker genuinely calls `worker.terminate()` to reclaim CPU/RAM/WebGPU.
 */

import { reactive, computed } from "vue";

export type ComputeWorkerId =
  | "ner-ml"
  | "hots-embed"
  | "visual-embed"
  | "hots-compute"
  | "channel-similarity"
  | "explorer-briefing"
  | "ner-graph-layout";

export type ComputeWorkerTab = "channel" | "explorer" | "listen" | "types";

export type ComputeWorkerStatus =
  | "stopped"
  | "idle"
  | "loading"
  | "running"
  | "paused"
  | "error";

export type ComputeResourceTier = "very-high" | "high" | "medium";

export interface ComputeWorkerActions {
  stop?: () => void;
  pause?: () => void;
  resume?: () => void;
  onAutoStartChange?: (enabled: boolean) => void;
}

export interface ComputeWorkerEntry {
  id: ComputeWorkerId;
  name: string;
  description: string;
  tabs: ComputeWorkerTab[];
  workerFile: string;
  engineLabel: string;
  memoryFootprintHint: string;
  resourceTier: ComputeResourceTier;
  workerAlive: boolean;
  status: ComputeWorkerStatus;
  provider: "webgpu" | "wasm" | "cpu" | null;
  detail: string;
  autoStartEnabled: boolean;
  canPause: boolean;
  startedAt: number | null;
  lastActiveAt: number | null;
}

const PREFS_STORAGE_KEY = "gingko_compute_worker_prefs_v1";

interface PersistedWorkerPrefs {
  autoStart: Partial<Record<ComputeWorkerId, boolean>>;
  ecoMode?: boolean;
}

function loadPersistedPrefs(): PersistedWorkerPrefs {
  if (typeof window === "undefined") return { autoStart: {} };
  try {
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return { autoStart: {} };
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return {
        autoStart:
          parsed.autoStart && typeof parsed.autoStart === "object"
            ? parsed.autoStart
            : {},
        ecoMode: Boolean(parsed.ecoMode),
      };
    }
  } catch {
    // ignore storage errors
  }
  return { autoStart: {} };
}

function savePersistedPrefs(prefs: PersistedWorkerPrefs): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // ignore storage quota errors
  }
}

const persistedPrefs = loadPersistedPrefs();

function initialAutoStart(id: ComputeWorkerId): boolean {
  const val = persistedPrefs.autoStart[id];
  return typeof val === "boolean" ? val : true;
}

const HEAVY_AUTO_START_IDS: ComputeWorkerId[] = [
  "ner-ml",
  "hots-embed",
  "visual-embed",
  "channel-similarity",
  "explorer-briefing",
];

const workerActionsMap = new Map<ComputeWorkerId, ComputeWorkerActions>();

const workersMap = reactive<Record<ComputeWorkerId, ComputeWorkerEntry>>({
  "ner-ml": {
    id: "ner-ml",
    name: "Local NER Neural Model",
    description: "Extracts named entities & relations locally using hybrid CJK BERT + GLiNER.",
    tabs: ["explorer"],
    workerFile: "nerInference.worker.ts",
    engineLabel: "CJK BERT + GLiNER · ONNX",
    memoryFootprintHint: "~100–430 MB",
    resourceTier: "very-high",
    workerAlive: false,
    status: "stopped",
    provider: null,
    detail: "Not started",
    autoStartEnabled: initialAutoStart("ner-ml"),
    canPause: true,
    startedAt: null,
    lastActiveAt: null,
  },
  "hots-embed": {
    id: "hots-embed",
    name: "Multilingual Neural Embeddings",
    description: "Semantic MiniLM-L12-v2 encoder for Listen Hots clustering & Explorer briefings.",
    tabs: ["listen", "explorer"],
    workerFile: "hotsEmbed.worker.ts",
    engineLabel: "MiniLM-L12-v2 · ONNX",
    memoryFootprintHint: "~115 MB",
    resourceTier: "very-high",
    workerAlive: false,
    status: "stopped",
    provider: null,
    detail: "Not started",
    autoStartEnabled: initialAutoStart("hots-embed"),
    canPause: false,
    startedAt: null,
    lastActiveAt: null,
  },
  "visual-embed": {
    id: "visual-embed",
    name: "Visual Avatar Embeddings",
    description: "Background avatar image embedding queue for visual similarity search.",
    tabs: ["channel"],
    workerFile: "visualEmbed.worker.ts",
    engineLabel: "Vision CLIP · ONNX",
    memoryFootprintHint: "~150 MB",
    resourceTier: "very-high",
    workerAlive: false,
    status: "stopped",
    provider: null,
    detail: "Not started",
    autoStartEnabled: initialAutoStart("visual-embed"),
    canPause: true,
    startedAt: null,
    lastActiveAt: null,
  },
  "hots-compute": {
    id: "hots-compute",
    name: "Hots Topic Clustering",
    description: "Off-thread TF-IDF, SimHash, and vector clustering for Listen Hots.",
    tabs: ["listen"],
    workerFile: "hots.worker.ts",
    engineLabel: "TF-IDF / Vector Clustering",
    memoryFootprintHint: "CPU burst",
    resourceTier: "high",
    workerAlive: false,
    status: "stopped",
    provider: null,
    detail: "Not started",
    autoStartEnabled: initialAutoStart("hots-compute"),
    canPause: false,
    startedAt: null,
    lastActiveAt: null,
  },
  "channel-similarity": {
    id: "channel-similarity",
    name: "Channel Similarity Indexer",
    description: "Builds & queries sharded channel similarity vectors from Types cache.",
    tabs: ["explorer", "types"],
    workerFile: "channelSimilarity.worker.ts",
    engineLabel: "Sharded Vector Indexer",
    memoryFootprintHint: "Index RAM",
    resourceTier: "high",
    workerAlive: false,
    status: "stopped",
    provider: null,
    detail: "Not started",
    autoStartEnabled: initialAutoStart("channel-similarity"),
    canPause: false,
    startedAt: null,
    lastActiveAt: null,
  },
  "explorer-briefing": {
    id: "explorer-briefing",
    name: "Feed Briefing Synthesizer",
    description: "Off-thread LexRank/MMR headline and takeaway synthesizer for Explorer feeds.",
    tabs: ["explorer"],
    workerFile: "briefing.worker.ts",
    engineLabel: "LexRank / MMR Worker",
    memoryFootprintHint: "Light CPU",
    resourceTier: "medium",
    workerAlive: false,
    status: "stopped",
    provider: null,
    detail: "Not started",
    autoStartEnabled: initialAutoStart("explorer-briefing"),
    canPause: false,
    startedAt: null,
    lastActiveAt: null,
  },
  "ner-graph-layout": {
    id: "ner-graph-layout",
    name: "Entity Graph Force Layout",
    description: "Physics force-directed layout solver for the expanded NER relation graph.",
    tabs: ["explorer"],
    workerFile: "nerGraphLayout.worker.ts",
    engineLabel: "Force Layout Solver",
    memoryFootprintHint: "Light CPU",
    resourceTier: "medium",
    workerAlive: false,
    status: "stopped",
    provider: null,
    detail: "Not started",
    autoStartEnabled: initialAutoStart("ner-graph-layout"),
    canPause: false,
    startedAt: null,
    lastActiveAt: null,
  },
});

const ecoModeState = reactive({
  enabled: Boolean(persistedPrefs.ecoMode),
});

function persistCurrentPrefs(): void {
  const autoStart: Partial<Record<ComputeWorkerId, boolean>> = {};
  (Object.keys(workersMap) as ComputeWorkerId[]).forEach((id) => {
    autoStart[id] = workersMap[id].autoStartEnabled;
  });
  savePersistedPrefs({
    autoStart,
    ecoMode: ecoModeState.enabled,
  });
}

export function registerComputeWorkerActions(
  id: ComputeWorkerId,
  actions: ComputeWorkerActions
): void {
  const existing = workerActionsMap.get(id) || {};
  workerActionsMap.set(id, { ...existing, ...actions });
}

export function updateComputeWorkerState(
  id: ComputeWorkerId,
  patch: Partial<
    Pick<
      ComputeWorkerEntry,
      "workerAlive" | "status" | "provider" | "detail" | "lastActiveAt"
    >
  >
): void {
  const entry = workersMap[id];
  if (!entry) return;
  const wasAlive = entry.workerAlive;

  if (patch.workerAlive !== undefined) entry.workerAlive = patch.workerAlive;
  if (patch.status !== undefined) entry.status = patch.status;
  if (patch.provider !== undefined) entry.provider = patch.provider;
  if (patch.detail !== undefined) entry.detail = patch.detail;

  const now = Date.now();
  if (!wasAlive && entry.workerAlive) {
    entry.startedAt = now;
  } else if (!entry.workerAlive) {
    entry.startedAt = null;
  }

  if (
    patch.lastActiveAt !== undefined
  ) {
    entry.lastActiveAt = patch.lastActiveAt;
  } else if (entry.status === "running" || entry.status === "loading") {
    entry.lastActiveAt = now;
  }
}

export function isWorkerAutoStartAllowed(id: ComputeWorkerId): boolean {
  const entry = workersMap[id];
  if (!entry) return true;
  return entry.autoStartEnabled;
}

export function setWorkerAutoStart(id: ComputeWorkerId, enabled: boolean): void {
  const entry = workersMap[id];
  if (!entry) return;
  entry.autoStartEnabled = enabled;

  if (enabled && ecoModeState.enabled) {
    ecoModeState.enabled = false;
  }

  persistCurrentPrefs();

  const actions = workerActionsMap.get(id);
  if (actions?.onAutoStartChange) {
    try {
      actions.onAutoStartChange(enabled);
    } catch {
      // ignore
    }
  }
}

export function stopComputeWorker(id: ComputeWorkerId): void {
  const actions = workerActionsMap.get(id);
  if (actions?.stop) {
    try {
      actions.stop();
    } catch {
      // ignore
    }
  }
  updateComputeWorkerState(id, {
    workerAlive: false,
    status: "stopped",
    provider: null,
    detail: "Unloaded (memory freed)",
  });
}

export function pauseComputeWorker(id: ComputeWorkerId): void {
  const actions = workerActionsMap.get(id);
  if (actions?.pause) {
    try {
      actions.pause();
    } catch {
      // ignore
    }
  }
}

export function resumeComputeWorker(id: ComputeWorkerId): void {
  const actions = workerActionsMap.get(id);
  if (actions?.resume) {
    try {
      actions.resume();
    } catch {
      // ignore
    }
  }
}

export function stopAllComputeWorkers(): void {
  (Object.keys(workersMap) as ComputeWorkerId[]).forEach((id) => {
    if (workersMap[id].workerAlive || workersMap[id].status === "running" || workersMap[id].status === "loading") {
      stopComputeWorker(id);
    }
  });
}

export function stopComputeWorkersForTab(tab: ComputeWorkerTab): void {
  (Object.keys(workersMap) as ComputeWorkerId[]).forEach((id) => {
    const entry = workersMap[id];
    if (
      entry.tabs.includes(tab) &&
      (entry.workerAlive || entry.status === "running" || entry.status === "loading")
    ) {
      stopComputeWorker(id);
    }
  });
}

export function setComputeEcoMode(enabled: boolean): void {
  ecoModeState.enabled = enabled;
  if (enabled) {
    for (const id of HEAVY_AUTO_START_IDS) {
      workersMap[id].autoStartEnabled = false;
      const actions = workerActionsMap.get(id);
      if (actions?.onAutoStartChange) {
        try {
          actions.onAutoStartChange(false);
        } catch {
          // ignore
        }
      }
      if (workersMap[id].workerAlive) {
        stopComputeWorker(id);
      }
    }
  } else {
    for (const id of HEAVY_AUTO_START_IDS) {
      workersMap[id].autoStartEnabled = true;
      const actions = workerActionsMap.get(id);
      if (actions?.onAutoStartChange) {
        try {
          actions.onAutoStartChange(true);
        } catch {
          // ignore
        }
      }
    }
  }
  persistCurrentPrefs();
}

export function useComputeWorkers() {
  const workersList = computed<ComputeWorkerEntry[]>(() =>
    Object.values(workersMap)
  );

  const activeWorkerCount = computed(
    () => workersList.value.filter((w) => w.workerAlive).length
  );

  const busyWorkerCount = computed(
    () =>
      workersList.value.filter(
        (w) => w.status === "running" || w.status === "loading"
      ).length
  );

  const heavyActiveCount = computed(
    () =>
      workersList.value.filter(
        (w) =>
          w.workerAlive &&
          (w.resourceTier === "very-high" || w.resourceTier === "high")
      ).length
  );

  const isEcoMode = computed(() => ecoModeState.enabled);

  return {
    workersMap,
    workersList,
    activeWorkerCount,
    busyWorkerCount,
    heavyActiveCount,
    isEcoMode,
    stopComputeWorker,
    pauseComputeWorker,
    resumeComputeWorker,
    stopAllComputeWorkers,
    stopComputeWorkersForTab,
    setWorkerAutoStart,
    setComputeEcoMode,
    isWorkerAutoStartAllowed,
  };
}
