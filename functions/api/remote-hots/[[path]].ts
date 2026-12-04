interface CloudflareRemoteHotsContext {
  request: Request;
  params?: {
    path?: string | string[];
  };
}

const REMOTE_HOTS_ORIGIN = 'https://tg-hots-mc.gogingko.net';
const ALLOWED_TIMESCALES = new Set(['today', 'yesterday', '3d', '7d', '30d']);
const ALLOWED_CHANNEL_SORTS = new Set(['impact', 'total_views', 'avg_views', 'post_count']);
const ALLOWED_POST_SORTS = new Set(['views', 'time_desc', 'time_asc', 'sim']);

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, x-gos-token',
  'Cache-Control': 'no-store',
};

function jsonError(status: number, error: string): Response {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: {
      ...CORS_HEADERS,
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export const onRequest = async (context: CloudflareRemoteHotsContext): Promise<Response> => {
  const method = context.request.method.toUpperCase();
  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const rawPath = context.params?.path;
  const segments = Array.isArray(rawPath)
    ? rawPath.filter(Boolean)
    : typeof rawPath === 'string'
      ? rawPath.split('/').filter(Boolean)
      : [];

  const reqUrl = new URL(context.request.url);
  let targetUrl: string | null = null;
  let targetMethod: 'GET' | 'POST' = 'GET';

  if (method === 'GET' && segments.length === 1 && segments[0] === 'status') {
    targetUrl = `${REMOTE_HOTS_ORIGIN}/api/status`;
  } else if (method === 'GET' && segments.length === 2 && segments[0] === 'hots') {
    const timescale = segments[1];
    if (!ALLOWED_TIMESCALES.has(timescale)) {
      return jsonError(400, `Invalid timescale: ${timescale}`);
    }
    const qs = new URLSearchParams();
    for (const key of ['folder', 'topic_type', 'sentiment', 'q']) {
      const val = reqUrl.searchParams.get(key)?.trim();
      if (val) qs.set(key, val);
    }
    const sort = reqUrl.searchParams.get('channel_sort')?.trim();
    if (sort && ALLOWED_CHANNEL_SORTS.has(sort)) {
      qs.set('channel_sort', sort);
    }
    const queryStr = qs.toString();
    targetUrl = `${REMOTE_HOTS_ORIGIN}/api/hots/${encodeURIComponent(timescale)}${queryStr ? `?${queryStr}` : ''}`;
  } else if (
    method === 'GET' &&
    segments.length === 5 &&
    segments[0] === 'hots' &&
    segments[2] === 'topics' &&
    segments[4] === 'posts'
  ) {
    const timescale = segments[1];
    const clusterId = Number(segments[3]);
    if (!ALLOWED_TIMESCALES.has(timescale)) {
      return jsonError(400, `Invalid timescale: ${timescale}`);
    }
    if (!Number.isInteger(clusterId) || clusterId < 0) {
      return jsonError(400, 'Invalid clusterId');
    }
    const qs = new URLSearchParams();
    const runIdRaw = reqUrl.searchParams.get('run_id');
    if (runIdRaw) {
      const runId = Number(runIdRaw);
      if (Number.isInteger(runId) && runId > 0) qs.set('run_id', String(runId));
    }
    const sort = reqUrl.searchParams.get('sort')?.trim();
    if (sort && ALLOWED_POST_SORTS.has(sort)) {
      qs.set('sort', sort);
    }
    const queryStr = qs.toString();
    targetUrl = `${REMOTE_HOTS_ORIGIN}/api/hots/${encodeURIComponent(timescale)}/topics/${clusterId}/posts${queryStr ? `?${queryStr}` : ''}`;
  } else if (
    method === 'POST' &&
    segments.length === 2 &&
    segments[0] === 'control' &&
    segments[1] === 'recompute-hots'
  ) {
    targetMethod = 'POST';
    const qs = new URLSearchParams();
    const ts = reqUrl.searchParams.get('timescale')?.trim();
    if (ts) {
      if (!ALLOWED_TIMESCALES.has(ts)) {
        return jsonError(400, `Invalid timescale: ${ts}`);
      }
      qs.set('timescale', ts);
    }
    const queryStr = qs.toString();
    targetUrl = `${REMOTE_HOTS_ORIGIN}/api/control/recompute-hots${queryStr ? `?${queryStr}` : ''}`;
  } else {
    return jsonError(404, 'Unknown remote hots endpoint');
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: targetMethod,
      headers: { Accept: 'application/json' },
    });
    const body = await upstream.text();
    return new Response(body, {
      status: upstream.status,
      headers: {
        ...CORS_HEADERS,
        'Content-Type': upstream.headers.get('content-type') || 'application/json; charset=utf-8',
      },
    });
  } catch {
    return jsonError(502, 'Failed to reach remote hots computing service');
  }
};
