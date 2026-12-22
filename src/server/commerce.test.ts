import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acceptsStoreOrigin, commerceRequest, isStorefrontPath } from "./commerce";

const origin = "https://boutique.example.test";
const target = "http://127.0.0.1:3001";

beforeEach(() => {
  vi.stubEnv("PUBLIC_ORIGIN", origin);
  vi.stubEnv("LC_COMMERCE_ORIGIN", target);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("routes shopper pages only on the integrated site", () => {
  expect(acceptsStoreOrigin(new URL(origin))).toBe(true);
  expect(acceptsStoreOrigin(new URL("https://different.example.test"))).toBe(false);
  for (const path of ["/", "/collections/rose", "/product/kurta", "/sample/gulabi", "/orders/123", "/robots.txt", "/sitemap.xml"])
    expect(isStorefrontPath(path)).toBe(true);
  for (const path of ["/admin-login", "/admin/online-store", "/api/invoices", "/trial-room"])
    expect(isStorefrontPath(path)).toBe(false);
  vi.stubEnv("LC_COMMERCE_ORIGIN", "");
  expect(acceptsStoreOrigin(new URL(origin))).toBe(false);
});

it("rejects foreign writes and staff calls without a Billing token before forwarding", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const foreign = new Request(origin + "/api/v1/cart", {
    method: "POST",
    headers: { origin: "https://other.example.test" },
  });
  expect((await commerceRequest(foreign)).status).toBe(403);
  const staff = new Request(origin + "/api/v1/staff/billing/session");
  expect((await commerceRequest(staff)).status).toBe(401);
  vi.stubEnv("LC_COMMERCE_ORIGIN", "https://other.example.test");
  expect((await commerceRequest(staff)).status).toBe(503);
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps staff credentials and shopper cookies separate on the same origin", async () => {
  const calls: Headers[] = [];
  vi.stubGlobal("fetch", async (_url: string, init: RequestInit) => {
    calls.push(new Headers(init.headers));
    const headers = new Headers();
    headers.append("set-cookie", "__Host-lc_guest=new; Secure; HttpOnly; Path=/");
    headers.append("set-cookie", "billing=ignored; Path=/");
    return new Response("ok", { headers });
  });
  const headers = { cookie: "billing=admin; __Host-lc_guest=old", authorization: "Bearer fixture" };
  const customer = await commerceRequest(
    new Request(origin + "/api/v1/customer/session", { headers }),
  );
  const staff = await commerceRequest(
    new Request(origin + "/api/v1/staff/billing/session", { headers }),
  );
  expect(calls[0]?.get("cookie")).toBe("__Host-lc_guest=old");
  expect(calls[0]?.get("authorization")).toBeNull();
  expect(calls[1]?.get("cookie")).toBeNull();
  expect(calls[1]?.get("authorization")).toBe("Bearer fixture");
  expect(customer.headers.getSetCookie()).toEqual([
    "__Host-lc_guest=new; Secure; HttpOnly; Path=/",
  ]);
  expect(staff.headers.getSetCookie()).toEqual([]);
});
