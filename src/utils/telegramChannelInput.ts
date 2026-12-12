export interface ParsedExplorerChannelInput {
  name: string;
  binit: string | null;
  displayValue: string;
  isTelegramUrl: boolean;
}

const TELEGRAM_HOSTS = new Set(["t.me", "telegram.me", "telegram.dog"]);

function safeDecodeSegment(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * Parses raw Explorer input into a standard Telegram channel username/identifier.
 * Supports full and protocol-less Telegram URLs such as:
 * - https://t.me/s/youthoctober1
 * - https://t.me/youthoctober1
 * - https://telegram.me/s/youthoctober1
 * - https://telegram.me/youthoctober1
 * - t.me/s/youthoctober1/123
 * - @youthoctober1
 * - youthoctober1?b=123
 */
export function parseExplorerChannelInput(raw: string): ParsedExplorerChannelInput {
  const trimmed = String(raw || "").trim();
  if (!trimmed) {
    return {
      name: "",
      binit: null,
      displayValue: "",
      isTelegramUrl: false,
    };
  }

  let candidateUrl: string | null = null;
  if (/^https?:\/\//i.test(trimmed)) {
    candidateUrl = trimmed;
  } else if (/^(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog)\//i.test(trimmed)) {
    candidateUrl = `https://${trimmed}`;
  }

  if (candidateUrl) {
    try {
      const url = new URL(candidateUrl);
      const host = url.hostname.toLowerCase().replace(/^www\./, "");
      if (TELEGRAM_HOSTS.has(host)) {
        const segments = url.pathname
          .split("/")
          .map((s) => safeDecodeSegment(s).trim())
          .filter(Boolean);

        let name = "";
        if (segments.length >= 2 && segments[0].toLowerCase() === "s") {
          name = segments[1].replace(/^@+/, "");
        } else if (
          segments.length >= 2 &&
          segments[0].toLowerCase() === "c" &&
          /^\d+$/.test(segments[1])
        ) {
          name = `-100${segments[1]}`;
        } else if (
          segments.length >= 2 &&
          segments[0].toLowerCase() === "joinchat"
        ) {
          name = `joinchat/${segments[1]}`;
        } else if (segments.length >= 1) {
          name = segments[0].replace(/^@+/, "");
        }

        const binit = url.searchParams.get("b")?.trim() || null;
        if (name) {
          return {
            name,
            binit,
            displayValue: binit ? `${name}?b=${binit}` : name,
            isTelegramUrl: true,
          };
        }
      }
    } catch {
      // Fall through to standard handle parsing if URL parsing fails
    }
  }

  let name = trimmed.replace(/^@+/, "");
  let binit: string | null = null;
  const bIdx = name.indexOf("?b=");
  if (bIdx !== -1) {
    binit = name.slice(bIdx + 3).trim() || null;
    name = name.slice(0, bIdx).trim();
  }

  return {
    name,
    binit,
    displayValue: binit ? `${name}?b=${binit}` : name,
    isTelegramUrl: false,
  };
}

/**
 * Extracts a channel exploration target from either:
 * - Path route: /explore/<CHANNEL_NAME>
 * - Redirect query param: /?explore=<CHANNEL_NAME>
 */
export function extractExploreRouteTarget(
  pathname: string,
  search: string
): { matched: boolean; target: ParsedExplorerChannelInput | null } {
  const params = new URLSearchParams(search || "");
  const queryB = params.get("b")?.trim() || null;

  const pathMatch = (pathname || "").match(/^\/explore(?:\/(.*))?$/i);
  if (pathMatch) {
    const rawSegment = (pathMatch[1] || "").replace(/\/+$/, "").trim();
    if (!rawSegment) {
      return { matched: true, target: null };
    }
    const decoded = safeDecodeSegment(rawSegment).trim();
    const parsed = parseExplorerChannelInput(decoded);
    if (!parsed.name) {
      return { matched: true, target: null };
    }
    const binit = parsed.binit || queryB;
    return {
      matched: true,
      target: {
        ...parsed,
        binit,
        displayValue: binit ? `${parsed.name}?b=${binit}` : parsed.name,
      },
    };
  }

  const exploreParam = params.get("explore");
  if (exploreParam !== null) {
    const trimmed = exploreParam.trim();
    if (!trimmed) {
      return { matched: true, target: null };
    }
    const parsed = parseExplorerChannelInput(trimmed);
    if (!parsed.name) {
      return { matched: true, target: null };
    }
    const binit = parsed.binit || queryB;
    return {
      matched: true,
      target: {
        ...parsed,
        binit,
        displayValue: binit ? `${parsed.name}?b=${binit}` : parsed.name,
      },
    };
  }

  return { matched: false, target: null };
}
