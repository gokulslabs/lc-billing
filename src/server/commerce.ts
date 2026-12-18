// Optional loopback bridge. Never forward Billing cookies or service-role credentials.
export async function commerceRequest(request: Request): Promise<Response> {
  const target = process.env["LC_COMMERCE_ORIGIN"];
  const url = new URL(request.url);
  if (
    !target ||
    !/^http:\/\/127\.0\.0\.1:\d+$/.test(target) ||
    url.hostname !== "127.0.0.1" ||
    !/^\/api\/v1\/(staff\/|media\/|products(?:\/|$))/.test(url.pathname)
  )
    return Response.json({ message: "Local commerce service is offline." }, { status: 503 });

  const token = request.headers.get("authorization");
  if (!token?.startsWith("Bearer ")) return new Response(null, { status: 401 });
  const write = !["GET", "HEAD"].includes(request.method);
  if (write && request.headers.get("origin") !== url.origin)
    return new Response(null, { status: 403 });
  const headers = new Headers({ authorization: token, origin: target });
  for (const key of ["content-type", "idempotency-key"]) {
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
    for (const key of ["content-type", "content-disposition", "retry-after"]) {
      const value = result.headers.get(key);
      if (value) output.set(key, value);
    }
    return new Response(result.body, { status: result.status, headers: output });
  } catch {
    return Response.json(
      { message: "Start the local commerce service and retry." },
      { status: 503 },
    );
  }
}
