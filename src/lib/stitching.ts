import { z } from "zod";

export const STITCHING_STATUSES = ["PENDING", "TRIAL", "READY", "DELIVERED"] as const;
export const TAILORING_CATEGORIES = ["Women", "Men", "Other"] as const;
export type TailoringCategory = (typeof TAILORING_CATEGORIES)[number];

export type StitchingStatus = (typeof STITCHING_STATUSES)[number];
export const STITCHING_DESCRIPTIONS = [
  "STITCHING",
  "AARI WORK + STITCHING",
  "AARI WORK + MAGGAM WORK + STITCHING",
] as const;

export type StitchingMeasurement = {
  label: string;
  value: string;
};

export type StitchingField = {
  id: string;
  label: string;
  sortOrder: number;
};

export type StitchingProduct = {
  id: string;
  name: string;
  measurements: StitchingField[];
};

export type StitchingOrder = {
  id: string;
  orderNo: string;
  customerId: string;
  customerName: string;
  customerPhone: string;
  productId: string;
  productName: string;
  bagNo: string | null;
  billNo?: string | null;
  masterId?: string | null;
  orderedOn: string;
  deliveryOn: string | null;
  status: StitchingStatus;
  amount: number;
  description?: string | null;
  processes?: string[];
  customerRecord?: boolean;
  tailorName?: string | null;
  wearer?: string | null;
  category?: TailoringCategory | null;
  design?: string | null;
  size?: string | null;
  notes?: string | null;
  otherMeasurements?: string | null;
  measurements: StitchingMeasurement[];
};

const day = z
  .string()
  .trim()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date.");

export const measurementSchema = z.object({
  label: z.string().trim().max(40, "Measurement name is too long."),
  value: z.string().trim().max(40, "Measurement is too long."),
});

export const stitchingStatusSchema = z.object({
  status: z.enum(STITCHING_STATUSES, { message: "Choose a status." }),
});

export const stitchingOrderSchema = z.object({
  customerId: z.string().uuid("Choose a customer."),
  productId: z.string().uuid("Choose a garment."),
  bagNo: z.string().trim().max(40, "Bag number is too long."),
  billNo: z.string().trim().min(1, "Enter the bill number.").max(40, "Bill number is too long."),
  orderedOn: day,
  deliveryOn: z.string().trim(),
  status: z.enum(STITCHING_STATUSES, { message: "Choose a status." }),
  amount: z.number().min(0, "Amount cannot be negative.").max(9_999_999, "Amount is too large."),
  measurements: z.array(measurementSchema).max(40, "Too many measurements."),
  description: z.enum(STITCHING_DESCRIPTIONS).nullable().optional(),
  processes: z.array(z.string().trim().min(1).max(40)).max(100).optional(),
  tailorId: z.string().uuid().nullable().optional(),
  masterId: z.string().uuid().nullable().optional(),
  wearer: z.string().trim().max(80).nullable().optional(),
  category: z.enum(TAILORING_CATEGORIES).nullable().optional(),
  design: z.string().trim().max(160).nullable().optional(),
  size: z.string().trim().max(40).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  otherMeasurements: z.string().trim().max(1000).nullable().optional(),
});

export type StitchingOrderInput = z.infer<typeof stitchingOrderSchema>;

export function nextOrderNo(existing: readonly string[]): string {
  let max = 0;
  for (const value of existing) {
    if (!/^\d+$/.test(value)) continue;
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) max = Math.max(max, parsed);
  }
  return String(max + 1);
}

export function cleanMeasurements(
  rows: readonly StitchingMeasurement[],
): StitchingMeasurement[] | string {
  const kept: StitchingMeasurement[] = [];
  for (const row of rows) {
    const label = row.label.trim();
    const value = row.value.trim();
    if (!label && !value) continue;
    if (!label) return "Enter a measurement name.";
    if (!value) return "Enter a measurement value.";
    kept.push({ label: label.toUpperCase(), value });
  }
  return kept;
}

export function zodMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}

export function whatsAppNumber(phone: string): string | null {
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith("0")) return `91${digits.slice(1)}`;
  if (digits.length === 12 && digits.startsWith("91")) return digits;
  return null;
}

export function measurementWhatsAppUrl(input: {
  customerName: string;
  orderNo: string;
  garment: string;
  measurements: readonly StitchingMeasurement[];
}): string | null {
  const lines = input.measurements
    .map((row) => ({ label: row.label.trim().toUpperCase(), value: row.value.trim() }))
    .filter((row) => row.label && row.value)
    .map((row) => `${row.label}: ${row.value}`);
  if (lines.length === 0) return null;
  const text = [
    "Ladies Collections",
    input.customerName.trim(),
    `Order ${input.orderNo}`,
    input.garment.trim(),
    "",
    ...lines,
  ].join("\n");
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}
