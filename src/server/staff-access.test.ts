import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

const { from, maybeSingle } = vi.hoisted(() => {
  const maybeSingle = vi.fn();
  const builder = { select: vi.fn(), eq: vi.fn(), maybeSingle };
  builder.select.mockReturnValue(builder);
  builder.eq.mockReturnValue(builder);
  return { from: vi.fn(() => builder), maybeSingle };
});

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from },
}));

import { checkModuleRequest } from "./staff-access";
import type { StaffAccess } from "@/lib/staff-access";

function appFor(access: StaffAccess) {
  const app = new Hono();
  app.use("*", async (c, next) => (await checkModuleRequest(c, access)) ?? next());
  app.all("*", (c) => c.json({ ok: true }));
  return app;
}

describe("staff module access", () => {
  const master: StaffAccess = { isAdmin: false, moduleKeys: ["stitching"], masterId: "master-1" };
  const order = "11111111-1111-4111-8111-111111111111";

  it("allows only assigned order details and status for a master", async () => {
    const app = appFor(master);
    expect((await app.request("/api/stitching-orders?view=orders")).status).toBe(200);
    expect((await app.request("/api/stitching-orders?view=records")).status).toBe(403);
    expect((await app.request("/api/invoices")).status).toBe(403);
    expect((await app.request(`/api/stitching-orders/${order}/billing`)).status).toBe(403);
    expect((await app.request("/api/stitching-orders", { method: "POST" })).status).toBe(403);
    maybeSingle.mockResolvedValueOnce({ data: { id: order }, error: null });
    expect((await app.request(`/api/stitching-orders/${order}/status`, { method: "PATCH" })).status).toBe(200);
    maybeSingle.mockResolvedValueOnce({ data: null, error: null });
    expect((await app.request(`/api/stitching-orders/${order}`)).status).toBe(404);
    expect(from).toHaveBeenCalledWith("stitching_orders");
  });

  it("separates attendance, campaigns and stock verification permissions", async () => {
    const app = appFor({ isAdmin: false, masterId: null, moduleKeys: ["whatsapp", "stock-verification"] });
    expect((await app.request("/api/counter/campaigns")).status).toBe(200);
    expect((await app.request("/api/counter/attendance")).status).toBe(403);
    expect((await app.request("/api/inventory/verification")).status).toBe(200);
    expect((await app.request(`/api/inventory/${order}/verify`, { method: "POST" })).status).toBe(200);
    expect((await app.request("/api/inventory")).status).toBe(403);
  });
});
