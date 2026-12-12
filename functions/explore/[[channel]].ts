interface CloudflareExploreContext {
  request: Request;
  params?: {
    channel?: string | string[];
  };
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export const onRequest = async (
  context: CloudflareExploreContext
): Promise<Response> => {
  const reqUrl = new URL(context.request.url);
  const rawRemainder = reqUrl.pathname
    .replace(/^\/explore\/?/i, "")
    .replace(/\/+$/, "")
    .trim();

  const targetUrl = new URL("/", reqUrl.origin);
  if (rawRemainder) {
    const decoded = safeDecode(rawRemainder).trim();
    if (decoded) {
      targetUrl.searchParams.set("explore", decoded);
    }
    const bParam = reqUrl.searchParams.get("b")?.trim();
    if (bParam) {
      targetUrl.searchParams.set("b", bParam);
    }
  }

  return Response.redirect(targetUrl.toString(), 302);
};
