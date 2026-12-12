import { expect, it, vi } from "vitest";

const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from, rpc } }));
vi.mock("@/server/guard", () => ({
  requireShop: async (_context: unknown, next: () => Promise<void>) => next(),
  denyUnlessAdmin: vi.fn(),
}));

import { invalidateCatalogueCache } from "./catalogue-cache";
import { inventoryRoutes } from "./inventory";
import { productGroupRoutes, productRoutes } from "./products";

function query(data: unknown[]) {
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    neq: vi.fn(() => builder),
    in: vi.fn(() => builder),
    gt: vi.fn(() => builder),
    order: vi.fn(() => builder),
    range: vi.fn(() => builder),
    overrideTypes: vi.fn(() => builder),
    then: (resolve: (value: unknown) => unknown) =>
      Promise.resolve({ data, error: null, count: data.length }).then(resolve),
  };
  return builder;
}

it("rolls child stock into the parent without mixing units or counting the same product twice", async () => {
  invalidateCatalogueCache();
  rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202" } });
  const groups = query([
    { id: "main", name: "Fabrics", code: "F", parent_id: null, discount_percent: 0 },
    { id: "child", name: "Cotton", code: "C", parent_id: "main", discount_percent: 0 },
    { id: "other", name: "Other", code: "X", parent_id: null, discount_percent: 0 },
  ]);
  const products = query([
    { id: "main-piece", group_id: "main", code: "F1", unit: "NO" },
    { id: "child-fabric", group_id: "child", code: "C1", unit: "MT" },
    { id: "other-piece", group_id: "other", code: "X1", unit: "NO" },
  ]);
  const stock = query([
    { product_id: "main-piece", quantity: 4 },
    { product_id: "child-fabric", quantity: 3 },
    { product_id: "child-fabric", quantity: 4.25 },
    { product_id: "other-piece", quantity: 1 },
  ]);
  from.mockImplementation((table: string) => {
    if (table === "product_groups") return groups;
    if (table === "products") return products;
    if (table === "inventory_items") return stock;
    throw new Error(`Unexpected table: ${table}`);
  });

  const categoryResponse = await productGroupRoutes.request("/");
  await expect(categoryResponse.json()).resolves.toMatchObject({
    groups: expect.arrayContaining([
      expect.objectContaining({ id: "main", productCount: 2 }),
      expect.objectContaining({ id: "child", parentId: "main", productCount: 1 }),
    ]),
  });
  const stockResponse = await productGroupRoutes.request("/stock-summary");
  expect(rpc).toHaveBeenCalledWith("shop_product_group_stock_summary");
  await expect(stockResponse.json()).resolves.toEqual({
    summaries: {
      main: { availableProducts: 2, pieces: 4, metres: 7.25 },
      child: { availableProducts: 1, pieces: 0, metres: 7.25 },
      other: { availableProducts: 1, pieces: 1, metres: 0 },
    },
  });
  expect((await productRoutes.request("/?groupId=main")).status).toBe(200);
  expect(products.in).toHaveBeenLastCalledWith("group_id", ["main", "child"]);
  expect((await productRoutes.request("/?groupId=child&picker=1")).status).toBe(200);
  expect(products.in).toHaveBeenLastCalledWith("group_id", ["child"]);
  expect((await inventoryRoutes.request("/?groupId=main")).status).toBe(200);
  expect(stock.in).toHaveBeenLastCalledWith("category_product.group_id", ["main", "child"]);
  expect((await inventoryRoutes.request("/?groupId=main&directGroup=1")).status).toBe(200);
  expect(stock.in).toHaveBeenLastCalledWith("category_product.group_id", ["main"]);
});
