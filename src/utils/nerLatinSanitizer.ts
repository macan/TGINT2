/**
 * Shared Latin / English entity plausibility validator used across both
 * deterministic regex rules (`explorerNer.ts`) and neural ML outputs (GLiNER / CJK+Multi).
 *
 * Prevents Title-Case English technical headers, maintenance banners, hosting/server names,
 * and common abstract nouns (e.g. "Disk Replacement", "Disk Replacement Schedule",
 * "Urgent Maintenance", "Woiden Server") from being misclassified as `person`.
 */

export type LatinSanitizerNerClassId =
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

const RX_LATIN_WORD = /[A-Za-zÀ-ÖØ-öø-ÿ]/;

// Lowercase words that cannot appear as tokens inside a real human person name
const LAT_NON_PERSON_WORDS = new Set([
  // Function words, pronouns, determiners, temporal words, generic headline words
  "the", "this", "that", "these", "those", "here", "there", "when", "where", "while",
  "after", "before", "during", "until", "since", "under", "over", "above", "below",
  "between", "through", "about", "against", "without", "within", "along", "across",
  "with", "from", "into", "onto", "upon", "near", "around", "behind", "beyond",
  "and", "or", "but", "nor", "for", "yet", "not", "all", "some", "any", "many", "most",
  "more", "less", "few", "each", "every", "both", "either", "neither", "other", "another",
  "such", "only", "just", "very", "also", "still", "even", "now", "then", "soon",
  "today", "tomorrow", "yesterday", "tonight", "daily", "weekly", "monthly", "yearly", "annual", "hourly",
  "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday",
  "january", "february", "march", "july",
  "september", "october", "november", "december",
  "first", "second", "third", "fourth", "fifth", "next", "last", "final", "initial",
  "new", "old", "high", "low", "big", "large", "full", "half",
  "bad", "better", "worse", "worst", "fast", "slow", "quick", "easy",
  "free", "paid", "open", "closed", "live", "dead", "real", "true", "false", "zero",
  "main", "core", "major", "minor", "total", "overall", "global", "local", "regional",
  "national", "international", "federal", "central", "internal", "external", "public", "private",
  "northern", "southern", "eastern", "western", "united", "royal", "general", "special",
  "official", "unofficial", "standard", "default", "custom", "manual", "auto", "automatic",
  "active", "inactive", "passive", "static", "dynamic", "direct", "indirect", "remote",
  "online", "offline", "digital", "virtual", "physical", "smart", "super", "ultra", "mega",
  "pro", "plus", "mini", "lite", "prime", "basic", "premium", "enterprise", "commercial",
  "however", "meanwhile", "furthermore", "additionally", "according", "therefore", "otherwise",
  "please", "thank", "thanks", "sorry", "hello", "welcome", "dear", "note", "notes",

  // Status, maintenance, incident, announcement & operations vocabulary
  "urgent", "critical", "important", "emergency", "immediate", "priority", "routine",
  "scheduled", "unscheduled", "planned", "unplanned", "expected", "unexpected", "estimated",
  "completed", "complete", "finished", "done", "resolved", "fixed", "restored", "recovered",
  "pending", "ongoing", "upcoming", "delayed", "postponed", "canceled", "cancelled",
  "failed", "failing", "broken", "degraded", "disrupted", "interrupted", "affected", "impacted",
  "operational", "available", "unavailable", "reachable", "unreachable", "stable", "unstable",
  "maintenance", "upgrade", "upgrades", "downgrade", "update", "updates", "updated", "updating",
  "replacement", "replace", "replacing", "install", "installation", "reinstall", "reinstallation",
  "migration", "migrate", "migrating", "deployment", "deploy", "deploying", "rollout", "rollback",
  "reboot", "restart", "shutdown", "reset", "recovery", "restore", "restoration", "repair",
  "patch", "patching", "hotfix", "fix", "fixes", "bug", "bugs", "bugfix", "error", "errors",
  "issue", "issues", "problem", "problems", "failure", "failures", "fault", "crash", "crashes",
  "outage", "outages", "downtime", "uptime", "incident", "incidents", "disruption", "interruption",
  "schedule", "schedules", "window", "windows", "timeline", "roadmap", "plan", "plans",
  "status", "health", "check", "checks", "monitor", "monitoring", "alert", "alerts", "warning", "warnings",
  "notice", "notices", "notification", "notifications", "announcement", "announcements",
  "advisory", "bulletin", "report", "reports", "summary", "overview", "digest", "recap",
  "review", "audit", "analysis", "briefing", "breaking", "news", "headline", "headlines",

  // IT, servers, hardware, networking, cloud & software vocabulary
  "server", "servers", "host", "hosts", "hosting", "node", "nodes", "cluster", "clusters",
  "disk", "disks", "drive", "drives", "storage", "volume", "volumes", "partition", "array", "raid",
  "nvme", "ssd", "hdd", "ram", "memory", "cpu", "gpu", "chip", "chips", "processor", "hardware",
  "software", "firmware", "middleware", "kernel", "driver", "drivers", "os", "bios", "uefi",
  "system", "systems", "infrastructure", "architecture", "environment", "platform", "platforms",
  "network", "networks", "networking", "bandwidth", "traffic", "throughput", "latency", "ping",
  "route", "routes", "routing", "router", "routers", "switch", "switches", "gateway", "gateways",
  "firewall", "proxy", "proxies", "vpn", "tunnel", "tunnels", "mesh", "edge", "cdn",
  "port", "ports", "socket", "protocol", "packet", "packets", "dns", "ssl", "tls", "cert", "certificate",
  "domain", "domains", "subdomain", "endpoint", "endpoints", "url", "urls", "link", "links", "ip", "ipv4", "ipv6",
  "cloud", "vps", "vm", "vms", "instance", "instances", "container", "containers", "pod", "pods",
  "rack", "datacenter", "region", "regions", "zone", "zones", "location", "locations", "mirror", "mirrors",
  "database", "databases", "db", "sql", "cache", "queue", "broker", "worker", "workers", "daemon",
  "backup", "backups", "snapshot", "snapshots", "archive", "archives", "image", "images", "iso",
  "panel", "portal", "dashboard", "console", "terminal", "shell", "cli", "gui", "api", "sdk",
  "app", "apps", "application", "applications", "client", "clients", "bot", "bots", "agent", "agents",
  "service", "services", "module", "modules", "plugin", "plugins", "extension", "extensions",
  "package", "packages", "library", "libraries", "framework", "engine", "runtime", "compiler",
  "version", "versions", "release", "releases", "build", "builds", "commit", "repo",
  "code", "script", "scripts", "config", "configuration", "setting", "settings", "option", "options",
  "feature", "features", "function", "functions", "tool", "tools", "utility", "utilities",
  "file", "files", "folder", "folders", "directory", "path", "log", "logs", "logging",
  "data", "dataset", "metric", "metrics", "stats", "statistics", "analytics", "telemetry",
  "security", "encryption", "decryption", "cipher", "token", "tokens", "keys", "secret", "secrets",
  "password", "passwords", "login", "logout", "signin", "signup", "auth", "oauth", "sso", "mfa", "2fa",
  "access", "permission", "permissions", "role", "roles", "quota", "quotas", "limit", "limits", "rate",
  "sync", "download", "downloads", "upload", "uploads", "transfer", "transfers", "import", "export",
  "stream", "streaming", "broadcast", "feed", "channel", "channels", "group", "groups", "chat", "forum",
  "message", "messages", "post", "posts", "thread", "threads", "comment", "comments", "reply", "replies",
  "website", "webpage", "web", "site", "sites", "pages", "blog", "wiki", "docs", "documentation",
  "guide", "guides", "manual", "manuals", "tutorial", "tutorials", "changelog", "readme", "faq",
  "desktop", "mobile", "tablet", "device", "devices", "phone", "laptop", "browser", "screen",

  // Accounts, billing, commerce, policy, organizations & generic roles
  "account", "accounts", "profile", "profiles", "user", "users", "member", "members",
  "customer", "customers", "subscriber", "subscribers", "visitor", "visitors", "guest",
  "admin", "admins", "administrator", "moderator", "owner", "operator", "staff", "team", "crew",
  "support", "help", "helpdesk", "ticket", "tickets", "contact", "contacts", "feedback", "survey",
  "billing", "invoice", "invoices", "payment", "payments", "checkout", "order", "orders",
  "subscription", "subscriptions", "renewal", "renewals", "refund", "refunds", "credit", "credits",
  "prices", "pricing", "cost", "costs", "fee", "fees", "discount", "discounts",
  "promo", "promotion", "coupon", "voucher", "offer", "offers", "deals", "sale", "sales",
  "trial", "tier", "tiers", "bundle", "membership", "license", "licenses", "warranty",
  "policy", "policies", "terms", "privacy", "agreement", "compliance", "rules", "guidelines",
  "market", "markets", "stock", "stocks", "index", "fund", "funds", "bank", "banking", "finance",
  "crypto", "wallet", "wallets", "exchange", "trading", "trade", "staking", "mining", "airdrop",
  "media", "press", "video", "videos", "photo", "photos", "audio", "podcast", "gallery",
  "click", "watch", "view", "join", "share", "follow", "subscribe", "source", "forwarded",
  "office", "center", "centre", "hub", "lab", "labs", "studio", "institute", "university", "college",
  "company", "corp", "corporation", "holdings", "foundation", "association", "alliance",
  "ministry", "department", "agency", "bureau", "committee", "commission", "council", "authority",
  "parliament", "congress", "senate", "house", "court", "police", "army", "navy", "forces", "force",
  "defense", "defence", "foreign", "party", "coalition", "bloc", "union",
  "president", "minister", "deputy", "secretary", "chairman", "chairwoman", "director", "commissioner",
  "spokesperson", "governor", "senator", "representative", "chancellor", "premier", "mayor", "judge",
  "prosecutor", "admiral", "commander", "ambassador", "chief", "executive", "officer", "ceo", "cfo", "cto",

  // Well-known tech / OS / platform brand words that are never human names
  "telegram", "whatsapp", "signal", "discord", "twitter", "youtube", "instagram", "facebook", "tiktok",
  "reddit", "github", "gitlab", "bitbucket", "cloudflare", "amazon", "google", "microsoft", "apple",
  "nvidia", "intel", "amd", "oracle", "cisco", "vmware", "proxmox", "linux", "windows", "macos",
  "ubuntu", "debian", "centos", "fedora", "alpine", "android", "docker", "kubernetes", "nginx",
  "apache", "redis", "postgres", "postgresql", "mysql", "mariadb", "mongodb", "sqlite",
  "wireguard", "openvpn", "shadowsocks", "v2ray", "trojan", "clash", "singbox", "hysteria",
  "openai", "chatgpt", "anthropic", "gemini", "deepseek", "llama", "mistral", "spacex",
]);

// Safe morphological patterns for English non-person abstract/tech nouns
// (deliberately avoids -ance/-ence/-ing/-ed/-al/-ic/-port/-ship/-rack that occur in real names like
// Lance, Pence, Jinping, King, Jared, Eric, Davenport, Blankenship, Barrack)
const RX_LAT_NON_PERSON_MORPH =
  /(?:tion|sion|ness|logy|graphy|ware|base|host|node|disk|sync|boot|load|grid|spec|tier|docs|mesh|form|tool|unit|item|task|mode|zone|code)$/i;

const RX_LAT_NON_PERSON_MENT = /ment$/i;
const RX_LAT_SAFE_MENT_NAMES = /^(?:clement|klement|clemence|amement)$/i;

// Tech camelCase / acronym tokens (e.g. NVMe, IPv6, iPhone, macOS, eBay, WiFi, HAX, EU-1)
// Allows real surnames like McCarthy, MacArthur, DeSantis, O'Brien, LaFontaine, DiCaprio, LeBlanc, VanDer
const RX_TECH_TOKEN =
  /^[a-z]+[A-Z]|^[A-Z]{2,}[a-z]|[0-9]|^[A-Z]{2,}$/;

// Title-case status/announcement prefixes like "[Completed]", "[Urgent]", "[Notice]"
const RX_STATUS_BRACKET_PREFIX =
  /^\s*[\[\(【](?:completed|urgent|notice|update|updated|alert|info|maintenance|resolved|scheduled|warning|important|announcement|breaking|fixed|outage|incident|status|new|beta|v\d+)[\]\)】]/i;

// Person-context cues that justify extracting a capitalized name even on a short/title-like line
const RX_EN_PERSON_CONTEXT_CUE =
  /\b(?:Mr\.?|Ms\.?|Mrs\.?|Dr\.?|Prof\.?|Sen\.?|Rep\.?|Gov\.?|Gen\.?|Col\.?|Lt\.?|Capt\.?|Sgt\.?|Rev\.?|Sir|Lord|Lady|Dame|Prince|Princess|King|Queen|Pope|Sheikh|Ayatollah|said|says|stated|told|announced|warned|claimed|argued|noted|added|confirmed|denied|met|meets|visited|arrived|spoke|testified|signed|appointed|named|elected|resigned|fired|arrested|charged|indicted|convicted|sentenced|killed|died|wrote|authored|founded|leads|headed|joins|joined)\b/i;

/**
 * Returns true if the sentence/line is predominantly Title-Case (e.g. email/Telegram subject lines,
 * maintenance headers, status banners like "Disk Replacement Schedule (HAX EU-1 and Woiden Server)").
 */
export function isTitleCaseHeadline(sentence: string): boolean {
  if (!sentence) return false;
  if (RX_STATUS_BRACKET_PREFIX.test(sentence)) return true;

  // Normal prose sentences ending in terminal punctuation or containing lowercase
  // finite verbs (e.g. "Theresa May, Max Verstappen, and John Key attended.") are not Title-Case headers.
  if (/[.?!]\s*$/.test(sentence)) return false;
  if (/\b(?:was|were|is|are|has|have|had|will|would|could|should|attended|mentioned|interviewed|discussed|signed|met|spoke)\b/.test(sentence)) {
    return false;
  }

  const words = sentence.match(/[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'-]*/g) || [];
  if (words.length < 3) return false;

  // Exclude short connector words ("and", "of", "in", "for", "to", "the", "a", "on", "at", "by", "or")
  const contentWords = words.filter((w) => w.length >= 3 && !/^(?:and|the|for|are|was|has|had|not|but|nor|yet|all|any|our|its|via|per|off|out)$/i.test(w));
  if (contentWords.length < 3) return false;

  let capitalizedCount = 0;
  for (const w of contentWords) {
    if (/^[A-ZÀ-ÖØ-Þ]/.test(w)) {
      capitalizedCount += 1;
    }
  }
  return capitalizedCount / contentWords.length >= 0.72;
}

/**
 * Returns true if `candidate` looks like a plausible Latin-script human person name.
 * Used for both rule-based `RX_PERSON_EN` and neural ML (GLiNER) `person` spans.
 */
export function isPlausibleLatinPersonName(
  candidate: string,
  contextSentence?: string,
  options?: { fromRuleRegex?: boolean }
): boolean {
  const clean = candidate.trim();
  if (!clean || clean.length < 3 || clean.length > 60) return false;
  if (!RX_LATIN_WORD.test(clean)) return true; // Non-Latin names handled by CJK/RU validators

  // Reject candidates containing digits, slashes, colons, brackets, or underscores
  if (/[0-9/:\\[\](){}_@#%$*=+<>|]/.test(clean)) return false;

  const rawWords = clean.split(/\s+/).filter(Boolean);
  if (rawWords.length === 0 || rawWords.length > 5) return false;

  // For un-cued regex extraction, require at least 2 words (First + Last)
  if (options?.fromRuleRegex && rawWords.length < 2) return false;

  // Reject Title-Case technical/announcement headers in un-cued regex extraction unless person cue exists
  if (
    options?.fromRuleRegex &&
    contextSentence &&
    isTitleCaseHeadline(contextSentence) &&
    !RX_EN_PERSON_CONTEXT_CUE.test(contextSentence)
  ) {
    return false;
  }

  let meaningfulWordCount = 0;
  for (const rawWord of rawWords) {
    // Allow single-letter middle initial like "F." or noble particle ("van", "von", "de", "der", "la", "al", "bin", "del", "da", "di")
    if (/^[A-Z]\.$/.test(rawWord)) continue;
    if (/^(?:van|von|de|der|den|la|le|du|des|al|el|bin|ibn|del|della|da|di|dos|das|st\.?)$/i.test(rawWord)) {
      continue;
    }

    // Strip possessive or punctuation edge
    const word = rawWord.replace(/^['-]+|['-]+$/g, "");
    if (!word) return false;
    meaningfulWordCount += 1;

    // Split hyphenated parts (e.g. "Ing-wen" or "EU-1") and validate each part
    const parts = word.split("-").filter(Boolean);
    for (const part of parts) {
      if (RX_TECH_TOKEN.test(part)) return false;

      const lower = part.toLowerCase();
      if (LAT_NON_PERSON_WORDS.has(lower)) return false;

      if (part.length >= 6 && RX_LAT_NON_PERSON_MORPH.test(part)) {
        return false;
      }
      if (
        part.length >= 7 &&
        RX_LAT_NON_PERSON_MENT.test(part) &&
        !RX_LAT_SAFE_MENT_NAMES.test(part)
      ) {
        return false;
      }
    }
  }

  if (meaningfulWordCount === 0) return false;
  if (options?.fromRuleRegex && meaningfulWordCount < 2) return false;

  // Guard single-word Latin person candidates (e.g. GLiNER tagging "Woiden" in "Woiden Server")
  if (meaningfulWordCount === 1 && contextSentence) {
    const escaped = clean.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const rxBrandContext = new RegExp(
      `\\b${escaped}\\s+(?:server|servers|vps|cloud|host|hosting|node|nodes|cluster|network|panel|platform|system|service|services|disk|drive|storage|os|linux|bot|app|api|inc|ltd|corp|llc|labs|studio|group|foundation|media|news|channel|datacenter|region)\\b`,
      "i"
    );
    if (rxBrandContext.test(contextSentence)) {
      return false;
    }
  }

  return true;
}

/**
 * Shared validator for Latin-script neural/rule spans across entity classes.
 * Returns the cleaned span or `null` if invalid.
 */
export function validateLatinEntitySpan(
  rawSpan: string,
  nerClass: LatinSanitizerNerClassId,
  contextSentence?: string,
  options?: { fromRuleRegex?: boolean }
): string | null {
  const clean = rawSpan.trim();
  if (!clean || clean.length < 2) return null;
  if (!RX_LATIN_WORD.test(clean)) return clean;

  if (nerClass === "person") {
    if (!isPlausibleLatinPersonName(clean, contextSentence, options)) {
      return null;
    }
  }

  return clean;
}
