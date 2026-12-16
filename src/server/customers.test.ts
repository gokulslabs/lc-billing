import { expect, it, vi } from "vitest";

const { from, rpc } = vi.hoisted(() => ({ from: vi.fn(), rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from, rpc } }));
vi.mock("@/server/guard", () => ({
  requireShop: async (_context: unknown, next: () => Promise<void>) => next(),
  denyUnlessAdmin: vi.fn(),
}));
vi.mock("@/server/stitching", () => ({
  tailoringRecordsAvailable: async () => true,
}));

import { customerRoutes } from "./customers";

function query(data: unknown, count?: number) {
  const result = { data, count, error: null };
  const builder = {
    select: vi.fn(() => builder),
    eq: vi.fn(() => builder),
    not: vi.fn(() => builder),
    neq: vi.fn(() => builder),
    gt: vi.fn(() => builder),
    in: vi.fn(() => builder),
    order: vi.fn(() => builder),
    range: vi.fn(() => builder),
    overrideTypes: vi.fn(() => builder),
    maybeSingle: vi.fn(() => Promise.resolve(result)),
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  };
  return builder;
}

it("counts distinct eligible bill dates and excludes measurement records from live tailoring totals", async () => {
  const dates = ["2026-12-06", "2026-11-25", "2026-12-06"];
  const customer = { id: "customer-1", name: "Sample Customer", phone: null };
  const eligibleBills = query(
    dates.map((date, index) => ({
      id: `bill-${index}`,
      customer_id: customer.id,
      billed_on: date,
    })),
  );
  const liveOrders = query(
    ["PENDING", "READY", "DELIVERED"].map((status) => ({ status, customer_id: customer.id })),
  );

  const products = query(
    ["product-1", "product-1", "product-2"].map((product_id) => ({ product_id })),
  );
  const returns = query([{ amount: 130 }, { amount: 20.5 }]);
  const billAmounts = query(
    dates.map((_, index) => ({
      invoice_id: `bill-${index}`,
      net: 1250,
      collected: 650,
      return_credit: index === 0 ? 20 : 0,
    })),
  );
  from.mockImplementation((table: string) => {
    if (table === "customers") return query(customer);
    if (table === "invoice_lines") return products;
    if (table === "payments") return returns;
    if (table === "invoices") {
      return {
        select: (columns: string) =>
          columns.includes("customer_id") ? eligibleBills : query([], 3),
      };
    }
    if (table === "stitching_orders") {
      return {
        select: (columns: string) =>
          columns === "customer_id, status" ? liveOrders : query([], 24),
      };
    }
    throw new Error(`Unexpected table: ${table}`);
  });
  rpc.mockImplementation((name: string) =>
    name === "shop_bill_breakdown"
      ? billAmounts
      : Promise.resolve({ data: [{ billed: 1250, collected: 650 }], error: null }),
  );

  const response = await customerRoutes.request("/customer-1/history");
  expect(response.status).toBe(200);
  expect(eligibleBills.not).toHaveBeenCalledWith("status", "in", "(draft,cancelled)");
  expect(products.not).toHaveBeenCalledWith("invoices.status", "in", "(draft,cancelled)");
  expect(products.neq).toHaveBeenCalledWith("product_id", expect.any(String));
  expect(returns.eq).toHaveBeenCalledWith("mode", "SALES RETURN");
  expect(liveOrders.eq).toHaveBeenCalledWith("customer_record", false);
  await expect(response.json()).resolves.toMatchObject({
    billTotal: 3,
    orderTotal: 24,
    activity: {
      purchaseDays: 2,
      productsBought: 2,
      outstandingBalance: 1780,
      recordedReturns: 150.5,
      firstPurchase: "2026-11-25",
      lastPurchase: "2026-12-06",
      tailoringOrders: { total: 3, open: 2 },
    },
  });
});
