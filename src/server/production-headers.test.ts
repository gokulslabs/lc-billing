import { afterEach, expect, it, vi } from "vitest";
import server from "../server";

vi.mock("./api", () => ({ api: {} }));
vi.mock("./trial-room", () => ({ trialRoomApi: {} }));
vi.mock("@tanstack/react-start/server-entry", () => ({
  default: { fetch: () => new Response("Staff page") },
}));

afterEach(() => vi.unstubAllEnvs());

it("protects the configured HTTPS storefront and staff pages behind Railway", async () => {
  vi.stubEnv("PUBLIC_ORIGIN", "https://www.ladiescollection.in");
  vi.stubEnv("RAILWAY_ENVIRONMENT", "production");
  for (const path of ["/admin-login", "/admin/dashboard", "/online-store-admin", "/store"]) {
    const request = new Request("http://localhost" + path, { headers: { host: "www.ladiescollection.in" } });
    const response = await server.fetch(request, {}, {});
    expect(response.status).toBe(200);
    expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(response.headers.get("x-frame-options")).toBe("DENY");
    expect(response.headers.get("cache-control")).toContain("no-store");
  }
});

it("preserves the collection path and query on the HTTPS domain redirect", async () => {
  const request = new Request("https://ladiescollection.in/collections?sort=new");
  const response = await server.fetch(request, {}, {});
  expect(response.headers.get("location")).toBe("https://www.ladiescollection.in/collections?sort=new");
  expect(response.headers.get("strict-transport-security")).toBe("max-age=31536000");
});
