import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  status: "paid",
  role: "admin",
  requested: vi.fn(),
  completed: vi.fn(async () => true),
}));
const id = "00000000-0000-4000-8000-000000000001";

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      let update: { status: string } | undefined;
      const filters = new Map<string, string>();
      const result = (single: boolean) => {
        if (table === "user_roles")
          return {
            data:
              filters.has("role") && filters.get("role") !== state.role
                ? []
                : [{ role: state.role }],
            error: null,
          };
        if (table === "invoices") {
          if (update) {
            state.status = update.status;
            return { data: { id }, error: null };
          }
          return {
            data: {
              id,
              bill_no: "1",
              customer_id: "customer",
              billed_on: "2026-12-01",
              status: state.status,
              remarks: null,
            },
            error: null,
          };
        }
        if (table === "customers") return { data: { name: "Test", phone: null }, error: null };
        return { data: single ? null : [], error: null };
      };
      const q = {
        select: () => q,
        eq: (key: string, value: string) => {
          filters.set(key, value);
          return q;
        },
        limit: () => q,
        order: () => q,
        range: () => q,
        update: (value: { status: string }) => {
          update = value;
          return q;
        },
        maybeSingle: async () => result(true),
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve(result(false)).then(resolve),
      };
      return q;
    },
  },
}));
vi.mock("./historical-bills", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./historical-bills")>()),
  historicalPaidIds: async () => new Set(["00000000-0000-4000-8000-000000000001"]),
  recordHistoricalReopen: state.requested,
  recordHistoricalReopened: state.completed,
  invalidateHistoricalBalances: vi.fn(),
}));

import { salesRoutes } from "./sales";

function app() {
  const server = new Hono<{ Variables: { userId: string } }>();
  server.use("*", async (c, next) => {
    c.set("userId", "actor");
    await next();
  });
  server.route("/invoices", salesRoutes);
  return server;
}

beforeEach(() => {
  state.status = "paid";
  state.role = "admin";
  state.requested.mockReset();
  state.completed.mockClear();
});

describe("historical bill reopening", () => {
  it("blocks editing corrected bills and reopens with an admin reason", async () => {
    const server = app();
    const edit = await server.request(`/invoices/${id}/payments`, { method: "POST" });
    expect(edit.status).toBe(409);
    const response = await server.request(`/invoices/${id}/historical-paid/reopen`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Client confirmed due" }),
    });
    expect(response.status).toBe(200);
    expect(state.status).toBe("open");
    expect(state.requested).toHaveBeenCalledWith(id, "actor", "Client confirmed due");
    expect(state.completed).toHaveBeenCalledWith(id, "actor", "Client confirmed due");
  });

  it("rejects staff and missing reasons before changing status", async () => {
    state.role = "staff";
    const response = await app().request(`/invoices/${id}/historical-paid/reopen`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reason: "Review" }),
    });
    expect(response.status).toBe(403);
    state.role = "admin";
    const missing = await app().request(`/invoices/${id}/historical-paid/reopen`, {
      method: "POST",
    });
    expect(missing.status).toBe(400);
    expect(state.status).toBe("paid");
    expect(state.requested).not.toHaveBeenCalled();
  });
});
