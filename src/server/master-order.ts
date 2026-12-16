import type { StitchingOrder } from "@/lib/stitching";

// Explicitly select work fields so future billing fields cannot leak to masters.
export function masterOrder(order: StitchingOrder) {
  const {
    id, orderNo, customerId, customerName, customerPhone, productId, productName,
    bagNo, masterId, orderedOn, deliveryOn, status, description, processes,
    customerRecord, tailorName, wearer, category, design, size, otherMeasurements,
    measurements,
  } = order;
  return {
    id, orderNo, customerId, customerName, customerPhone, productId, productName,
    bagNo, masterId, orderedOn, deliveryOn, status, description, processes,
    customerRecord, tailorName, wearer, category, design, size, otherMeasurements,
    measurements,
  };
}
