import { describe, expect, it } from "vitest";
import type { StitchingOrder } from "@/lib/stitching";
import { masterOrder } from "./master-order";

describe("master order visibility", () => {
  it("returns work details without financial or private billing fields", () => {
    const order: StitchingOrder = {
      id: "1", orderNo: "2589", customerId: "2", customerName: "Customer",
      customerPhone: "", productId: "3", productName: "Blouse", bagNo: "4",
      billNo: "INV-1", orderedOn: "2026-12-17", deliveryOn: null,
      status: "PENDING", amount: 500, notes: "Charge ₹500",
      measurements: [{ label: "Chest", value: "36" }],
    };
    const result = masterOrder(order);
    expect(result).toMatchObject({ orderNo: "2589", measurements: order.measurements });
    expect(result).not.toHaveProperty("amount");
    expect(result).not.toHaveProperty("billNo");
    expect(result).not.toHaveProperty("notes");
  });
});
