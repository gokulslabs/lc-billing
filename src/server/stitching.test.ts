import { beforeEach, describe, expect, it, vi } from "vitest";

const { from } = vi.hoisted(() => ({ from: vi.fn() }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from },
}));

vi.mock("@/server/guard", () => ({
  requireShop: async (_context: unknown, next: () => Promise<void>) => next(),
  denyUnlessAdmin: vi.fn(),
}));

import { settingsRoutes } from "./settings";
import { stitchingRoutes } from "./stitching";

function query(result: { data: unknown[]; error: null }) {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "order", "range"]) {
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
});
