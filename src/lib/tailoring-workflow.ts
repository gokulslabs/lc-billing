import { z } from "zod";
import { measurementSchema } from "@/lib/stitching";

export const TAILORING_SERVICE_PRODUCT = "88904a41-c2f0-4b6d-ab7a-b4bbe13c37b1";
export const TAILORING_SERVICE_GROUP = "c6ee1e16-90bb-4f6a-a2f5-b854e9193676";

export const familyMeasurementSchema = z.object({
  productId: z.string().uuid("Choose a garment."),
  personName: z.string().trim().min(1, "Enter the person's name.").max(80),
  measurements: z.array(measurementSchema).min(1, "Add at least one measurement.").max(40),
});

export type FamilyMeasurementInput = z.infer<typeof familyMeasurementSchema>;
export type FamilyMeasurement = FamilyMeasurementInput & { id: string };

export type TailorOption = { id: string; name: string };
export type TailoringBilling = {
  tailorId: string | null;
  billingEnabled: boolean;
  bill: { id: string; billNo: string; status: string; amount: number } | null;
};
export type BillableStitching = { id: string; orderNo: string; garment: string; amount: number };

export type TailoringListDetails = {
  tailorName: string | null;
  billingEnabled: boolean;
  bill: { id: string; billNo: string } | null;
};
