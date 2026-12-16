import { beforeEach, describe, expect, it, vi } from "vitest";

const { from } = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from },
}));

vi.mock("@/server/guard", () => ({
  requireShop: async (_context: unknown, next: () => Promise<void>) => next(),
  denyUnlessAdmin: vi.fn(),
}));

vi.mock("@/server/staff-access", () => ({
  loadStaffAccess: async () => ({ isAdmin: true, masterId: null, moduleKeys: [] }),
  staffDb: { from },
}));

import { settingsRoutes } from "./settings";
import { stitchingRoutes } from "./stitching";

function query(result: { data: unknown[]; error: null }) {
  const builder: Record<string, unknown> = {};
  for (const method of [
    "select",
    "order",
    "range",
    "limit",
    "eq",
    "in",
    "gte",
    "lte",
    "overrideTypes",
  ]) {
    builder[method] = vi.fn(() => builder);
  }
  builder["then"] = (
    resolve: (value: typeof result) => unknown,
    reject?: (reason: unknown) => unknown,
  ) => Promise.resolve(result).then(resolve, reject);
  return builder;
}

describe("stitching garment options API", () => {
  beforeEach(() => {
    from.mockReset();
    from.mockImplementation((table: string) => {
      if (table === "stitching_products") {
        return query({ data: [{ id: "garment-1", name: "BLOUSE", sort_order: 1 }], error: null });
      }
      if (table === "stitching_measurement_fields") {
        return query({
          data: [
            { id: "field-1", stitching_product_id: "garment-1", label: "WAIST", sort_order: 1 },
          ],
          error: null,
        });
      }
      if (table === "stitching_processes") return query({ data: [], error: null });
      throw new Error(`Unexpected table: ${table}`);
    });
  });

  it("serves the same garment and measurement fields to Tailoring and Settings", async () => {
    const [response, settings] = await Promise.all([
      stitchingRoutes.request("/products"),
      settingsRoutes.request("/"),
    ]);

    expect(response.status).toBe(200);
    expect(settings.status).toBe(200);
    const garment = {
      id: "garment-1",
      name: "BLOUSE",
      measurements: [{ id: "field-1", label: "WAIST", sortOrder: 1 }],
    };
    await expect(response.json()).resolves.toEqual({ products: [garment] });
    await expect(settings.json()).resolves.toEqual({
      garments: [{ ...garment, sortOrder: 1 }],
      processes: [],
    });
  });

  it("returns the assigned tailor for both the order report and its full export", async () => {
    const order = query({
      data: [
        {
          id: "order-1",
          order_no: "701",
          customer_id: "customer-1",
          stitching_product_id: "garment-1",
          customer_record: false,
          ordered_on: "2026-11-10",
          delivery_on: "2026-11-14",
          status: "PENDING",
          wearer: "Family member",
          amount: 300,
          assigned_tailor: { full_name: "Sample Tailor" },
        },
      ],
      error: null,
    });
    from.mockImplementation((table: string) => {
      if (table === "stitching_orders") return order;
      if (table === "tailoring_masters") return query({ data: [], error: null });
      if (table === "customers")
        return query({
          data: [{ id: "customer-1", name: "Sample Customer", phone: null }],
          error: null,
        });
      if (table === "stitching_products")
        return query({ data: [{ id: "garment-1", name: "BLOUSE" }], error: null });
      throw new Error(`Unexpected table: ${table}`);
    });
    for (const exportQuery of ["", "&export=1"]) {
      const response = await stitchingRoutes.request(
        `/?view=orders&from=2026-11-01&to=2026-11-30${exportQuery}`,
      );
      expect(response.status).toBe(200);
      await expect(response.json()).resolves.toMatchObject({
        orders: [{ orderNo: "701", wearer: "Family member", tailorName: "Sample Tailor" }],
        total: 1,
      });
    }
    expect(order["select"]).toHaveBeenCalledWith(
      expect.stringContaining(
        "assigned_tailor:employees!stitching_orders_tailor_id_fkey(full_name)",
      ),
      { count: "exact" },
    );
    expect(order["eq"]).toHaveBeenCalledWith("customer_record", false);
  });
});
