import { blankToNull } from "@/lib/customers";
import type { StitchingOrderInput } from "@/lib/stitching";

export function tailoringOrderValues(
  input: Omit<StitchingOrderInput, "customerId" | "measurements" | "billNo"> & { billNo?: string },
) {
  return {
    stitching_product_id: input.productId,
    bag_no: blankToNull(input.bagNo),
    ...(input.billNo !== undefined ? { manual_bill_no: blankToNull(input.billNo) } : {}),
    ...(input.masterId !== undefined ? { master_id: input.masterId } : {}),
    ordered_on: input.orderedOn,
    delivery_on: input.deliveryOn || null,
    status: input.status,
    amount: input.amount,
    ...(input.description !== undefined ? { description: input.description } : {}),
    ...(input.processes !== undefined ? { processes: input.processes } : {}),
    ...(input.tailorId !== undefined ? { tailor_id: input.tailorId } : {}),
    ...(input.wearer !== undefined ? { wearer: input.wearer || null } : {}),
    ...(input.category !== undefined ? { garment_category: input.category } : {}),
    ...(input.design !== undefined ? { design_details: input.design || null } : {}),
    ...(input.size !== undefined ? { garment_size: input.size || null } : {}),
    ...(input.notes !== undefined ? { tailoring_notes: input.notes || null } : {}),
    ...(input.otherMeasurements !== undefined
      ? { other_measurements: input.otherMeasurements || null }
      : {}),
  };
}
