// Only the integrated build has a private commerce origin. Keep Billing's
// admin, auth, trial room and other APIs on the existing server.
const storefrontPage =
  /^\/(?:collections|product|sample|account|orders|wishlist|checkout|our-story|delivery|privacy|terms|returns|contact|images|assets|templates)(?:\/|$)/;
const shopCookie = /^(?:__Host-)?lc_(?:guest|customer)=/;

// The commerce service only listens on loopback. In a hosted build the public
// origin must also match the exact HTTPS site configured by the operator.
export function acceptsStoreOrigin(url: URL) {
  const origin = process.env["PUBLIC_ORIGIN"];
  return (
    Boolean(process.env["LC_COMMERCE_ORIGIN"]) &&
    url.origin === origin &&
    (url.protocol === "https:" || url.hostname === "127.0.0.1")
  );
}

export function isStorefrontPath(path: string) {
  return (
    path === "/" ||
    path === "/robots.txt" ||
    path === "/sitemap.xml" ||
    path === "/favicon.svg" ||
    storefrontPage.test(path)
  );
}

export async function commerceRequest(request: Request): Promise<Response> {
  const target = process.env["LC_COMMERCE_ORIGIN"];
  const url = new URL(request.url);
  const api = url.pathname.startsWith("/api/v1/");
  if (
    !target ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(target) ||
    target === url.origin ||
    !acceptsStoreOrigin(url) ||
    (!api && !isStorefrontPath(url.pathname))
  )
    return Response.json({ message: "Online Store is offline." }, { status: 503 });

  const write = !["GET", "HEAD"].includes(request.method);
  if (write && (!api || request.headers.get("origin") !== url.origin))
    return new Response(null, { status: 403 });

  // Staff use a Billing bearer token. Customer requests only carry the
  // storefront's own two cookies, including when a cashier is also signed in.
  const staff = url.pathname.startsWith("/api/v1/staff/");
  const token = request.headers.get("authorization");
  const headers = new Headers({ origin: url.origin });
  if (staff || (token && url.pathname.startsWith("/api/v1/media/"))) {
    if (!token?.startsWith("Bearer ")) return new Response(null, { status: 401 });
    headers.set("authorization", token);
  } else if (api) {
    const cookies = (request.headers.get("cookie") ?? "")
      .split(/;\s*/)
      .filter((c) => shopCookie.test(c));
    if (cookies.length) headers.set("cookie", cookies.join("; "));
  }
  for (const key of ["accept", "content-type", "idempotency-key"]) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  try {
    const options: RequestInit & { duplex: "half" } = {
      method: request.method,
      headers,
      body: request.body,
      duplex: "half",
      signal: request.signal,
      redirect: "error",
    };
    const result = await fetch(target + url.pathname + url.search, options);
    const output = new Headers();
    for (const key of [
      "content-type",
      "content-disposition",
      "retry-after",
      "cache-control",
      "x-robots-tag",
    ]) {
      const value = result.headers.get(key);
      if (value) output.set(key, value);
    }
    if (api && !staff) {
      for (const value of result.headers.getSetCookie()) {
        if (shopCookie.test(value)) output.append("set-cookie", value);
      }
    }
    return new Response(result.body, { status: result.status, headers: output });
  } catch {
    return Response.json(
      { message: "Online Store is unavailable. Please retry." },
      { status: 503 },
    );
  }
}
