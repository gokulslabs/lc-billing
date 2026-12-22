import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { from, rpc, setRoleRows } = vi.hoisted(() => {
  let roleRows: { data: { role: string }[] | null; error: null } = { data: [], error: null };
  let filters: [string, string][] = [];
  const builder = {
    select: vi.fn(() => {
      filters = [];
      return builder;
    }),
    eq: vi.fn((column: string, value: string) => {
      filters.push([column, value]);
      return builder;
    }),
    then: (resolve: (value: typeof roleRows) => unknown, reject?: (reason: unknown) => unknown) => {
      const data =
        roleRows.data?.filter((row) =>
          filters.every(([column, value]) => column !== "role" || row.role === value),
        ) ?? null;
      return Promise.resolve({ ...roleRows, data }).then(resolve, reject);
    },
  };
  const from = vi.fn(() => builder);
  const rpc = vi.fn(async () => ({ data: {}, error: null }));
  const setRoleRows = (rows: { role: string }[]) => {
    roleRows = { data: rows, error: null };
  };
  return { from, rpc, setRoleRows };
});

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from, rpc },
}));
vi.mock("./historical-bills", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./historical-bills")>()),
  historicalBalances: vi.fn(async () => []),
  historicalPaidIds: vi.fn(async () => new Set<string>()),
}));

import { denyUnlessAdmin, requireShop } from "./guard";
import { customerRoutes } from "./customers";
import { inventoryRoutes } from "./inventory";
import { salesRoutes } from "./sales";
import { stitchingRoutes } from "./stitching";
import { reportRoutes } from "./reports";

function shopApp() {
  const app = new Hono<{ Variables: { userId: string } }>();
  app.use("*", async (c, next) => {
    c.set("userId", "test-user");
    await next();
  });
  app.get("/shop", requireShop, (c) => c.text("shop data"));
  app.get("/admin-export", async (c) => {
    const denied = await denyUnlessAdmin(c);
    if (denied) return denied;
    return c.text("export data");
  });
  return app;
}

describe("shop role guards", () => {
  beforeEach(() => {
    from.mockClear();
    setRoleRows([]);
  });

  it("blocks an authenticated account without a shop role", async () => {
    const response = await shopApp().request("/shop");
    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "You do not have access to the shop.",
    });
  });

  it("allows a staff role into shop routes but blocks admin-only exports", async () => {
    setRoleRows([{ role: "staff" }]);
    const app = shopApp();

    expect((await app.request("/shop")).status).toBe(200);
    const exportResponse = await app.request("/admin-export");
    expect(exportResponse.status).toBe(403);
    await expect(exportResponse.json()).resolves.toEqual({ error: "Only an admin can export." });
  });

  it("allows an admin role to use shop routes and admin-only exports", async () => {
    setRoleRows([{ role: "admin" }]);
    const app = shopApp();

    expect((await app.request("/shop")).status).toBe(200);
    expect((await app.request("/admin-export")).status).toBe(200);
  });

  it("restricts advanced analytics exports to admins", async () => {
    const app = shopApp();
    app.route("/reports", reportRoutes);
    setRoleRows([{ role: "staff" }]);
    const staffResponse = await app.request(
      "/reports/advanced-analytics?from=2026-11-01&to=2026-11-28&section=customers&export=1",
    );
    expect(staffResponse.status).toBe(403);
    expect(rpc).not.toHaveBeenCalled();

    setRoleRows([{ role: "admin" }]);
    const adminResponse = await app.request(
      "/reports/advanced-analytics?from=2026-11-01&to=2026-11-28&section=customers&export=1",
    );
    expect(adminResponse.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith(
      "shop_advanced_analytics",
      expect.objectContaining({ p_section: "customers" }),
    );
  });

  it.each([
    "/sales?export=1",
    "/sales/due?export=1",
    "/sales/unrecorded?export=1",
    "/inventory?export=1",
    "/stitching?export=1&q=search",
    "/customers/00000000-0000-0000-0000-000000000000/history?export=1",
  ])("rejects staff exports at %s before querying shop records", async (path) => {
    setRoleRows([{ role: "staff" }]);
    const app = shopApp();
    app.route("/sales", salesRoutes);
    app.route("/inventory", inventoryRoutes);
    app.route("/stitching", stitchingRoutes);
    app.route("/customers", customerRoutes);

    const response = await app.request(path);
    expect(response.status).toBe(403);
    expect(from.mock.calls).toEqual([["user_roles"], ["user_roles"]]);
  });
});
