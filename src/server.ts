import "./lib/error-capture";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { consumeLastCapturedError } from "./lib/error-capture";
import { renderErrorPage } from "./lib/error-page";
import { acceptsStoreOrigin, commerceRequest, isStorefrontPath } from "./server/commerce";
import { api } from "./server/api";
import { trialRoomApi } from "./server/trial-room";
import { trialRoomApiPath } from "./lib/trial-room";

type ServerEntry = {
  fetch: (request: Request, env: unknown, ctx: unknown) => Promise<Response> | Response;
};

let serverEntryPromise: Promise<ServerEntry> | undefined;

async function getServerEntry(): Promise<ServerEntry> {
  if (!serverEntryPromise) {
    serverEntryPromise = import("@tanstack/react-start/server-entry").then(
      (m) => (m.default ?? m) as ServerEntry,
    );
  }
  return serverEntryPromise;
}

// h3 swallows in-handler throws into a normal 500 Response with body
// {"unhandled":true,"message":"HTTPError"} — try/catch alone never fires for those.
async function normalizeCatastrophicSsrResponse(response: Response): Promise<Response> {
  if (response.status < 500) return response;
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("application/json")) return response;

  const body = await response.clone().text();
  if (!isH3SwallowedErrorBody(body)) return response;

  console.error(consumeLastCapturedError() ?? new Error(`h3 swallowed SSR error: ${body}`));
  return new Response(renderErrorPage(), {
    status: 500,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function isH3SwallowedErrorBody(body: string): boolean {
  try {
    const payload = JSON.parse(body) as { unhandled?: unknown; message?: unknown };
    return payload.unhandled === true && payload.message === "HTTPError";
  } catch {
    return false;
  }
}

function protectResponse(
  response: Response,
  noStore: boolean,
  denyFraming: boolean,
  isProduction: boolean,
): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  if (isProduction) headers.set("Strict-Transport-Security", "max-age=31536000");
  if (noStore) headers.set("Cache-Control", "private, no-store");
  if (denyFraming) {
    headers.append("Content-Security-Policy", "frame-ancestors 'none'");
    headers.set("X-Frame-Options", "DENY");
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function securityPath(pathname: string): string {
  // The router accepts percent-encoded letters in static route segments.
  return pathname
    .replace(/%([\da-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .toLowerCase()
    .replace(/\/+$/, "");
}

export default {
  async fetch(request: Request, env: unknown, ctx: unknown) {
    let url = new URL(request.url);
    // Railway terminates TLS upstream. Restore the configured public origin
    // only for requests addressed to its public host.
    const publicOrigin = process.env["PUBLIC_ORIGIN"];
    if (process.env["RAILWAY_ENVIRONMENT"] && publicOrigin) {
      const publicUrl = new URL(publicOrigin);
      const host = request.headers.get("host")?.toLowerCase();
      const forwardedHost = request.headers.get("x-forwarded-host")?.toLowerCase();
      if (host === publicUrl.host || forwardedHost === publicUrl.host) {
        url = new URL(url.pathname + url.search, publicUrl.origin);
        request = new Request(url, request);
      }
    }
    const { hostname, pathname } = url;
    // Send the bare domain's customer pages to the Silk in Motion storefront.
    // Staff and API routes remain available on the billing domain.
    const requestHost = request.headers.get("host")?.toLowerCase().split(":")[0];
    if (
      (hostname === "ladiescollection.in" || requestHost === "ladiescollection.in") &&
      (request.method === "GET" || request.method === "HEAD") &&
      isStorefrontPath(pathname)
    ) {
      const destination = new URL("https://www.ladiescollection.in");
      destination.pathname = pathname;
      destination.search = url.search;
      return protectResponse(Response.redirect(destination, 302), false, true, true);
    }
    const path = securityPath(pathname);
    const isApi = path === "/api" || path.startsWith("/api/");
    const isStaffPage =
      path === "/admin" || path.startsWith("/admin/") || path === "/admin-login" ||
      path === "/online-store-admin" || path === "/store";
    // The Lovable editor embeds its own preview. Railway serves the live staff app.
    const isProduction =
      hostname.endsWith(".up.railway.app") ||
      (url.protocol === "https:" && url.origin === publicOrigin);
    const denyFraming = isStaffPage && isProduction;
    const noStore = isApi || isStaffPage;

    try {
      // Show the bundled customer site while the hosted commerce service is being configured.
      if (
        process.env["LC_STOREFRONT_BUNDLE"] === "1" &&
        !process.env["LC_COMMERCE_ORIGIN"] &&
        isStorefrontPath(pathname) &&
        !/^\/(assets|images|templates)(?:\/|$)/.test(pathname) &&
        request.method === "GET"
      ) {
        const html = await readFile(resolve("public/shopfront/index.html"), "utf8");
        return protectResponse(
          new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }),
          false,
          true,
          isProduction,
        );
      }
      if (acceptsStoreOrigin(url)) {
        if (isStorefrontPath(pathname)) {
          return protectResponse(await commerceRequest(request), false, true, isProduction);
        }
        if (path === "/shop" || path.startsWith("/shop/") || path === "/cart") {
          return Response.redirect(
            new URL(path === "/cart" ? "/checkout" : "/collections", request.url),
          );
        }
      }
      if (pathname.startsWith("/api/v1/")) {
        return protectResponse(await commerceRequest(request), true, true, isProduction);
      }
      if (pathname === trialRoomApiPath) {
        return protectResponse(
          await trialRoomApi.fetch(request),
          noStore,
          denyFraming,
          isProduction,
        );
      }
      if (pathname === "/api" || pathname.startsWith("/api/")) {
        return protectResponse(await api.fetch(request), noStore, denyFraming, isProduction);
      }
      const handler = await getServerEntry();
      const response = await handler.fetch(request, env, ctx);
      return protectResponse(
        await normalizeCatastrophicSsrResponse(response),
        noStore,
        denyFraming,
        isProduction,
      );
    } catch (error) {
      console.error(error);
      const response = new Response(renderErrorPage(), {
        status: 500,
        headers: { "content-type": "text/html; charset=utf-8" },
      });
      return protectResponse(response, noStore, denyFraming, isProduction);
    }
  },
};
