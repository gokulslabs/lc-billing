import type { Product } from "@/lib/products";
import { z } from "zod";
import type { Unit } from "@/lib/products";
import { sharedLotInventoryNumbers } from "@/lib/shared-lot-inventory";

export type ProductStock = Product & {
  categoryName: string;
  subcategoryName: string | null;
  availableQuantity: number;
};

export type InventoryItem = {
  id: string;
  inventoryNo: string;
  productId: string;
  productCode: string;
  productName: string;
  groupName: string;
  unit: Unit;
  price: number;
  quantity: number;
  status: string;
  verifiedAt?: string | null;
  verifiedQuantity?: number | null;
};

export const stockStatusSchema = z.enum(["available", "sold"], {
  error: "Choose available or sold.",
});

export const stockQuantitySchema = z.object({
  quantity: z
    .number()
    .min(0, "Quantity cannot be negative.")
    .max(999_999, "Quantity is too large."),
});

const quantity = z.number().positive("Enter a quantity.").max(999_999, "Quantity is too large.");

export const inventorySchema = z.object({
  productId: z.string().uuid("Choose a product."),
  inventoryNo: z.string().trim().max(40, "Inventory number is too long."),
  quantity,
});

const supplierName = z.string().trim().max(80, "Supplier name is too long.");
const supplierBillNo = z.string().trim().max(40, "Supplier bill number is too long.");
const cost = z.number().min(0, "Cost cannot be negative.").max(9_999_999, "Cost is too large.");

export const stockReceiptSchema = inventorySchema
  .extend({
    supplierName: supplierName.default(""),
    supplierBillNo: supplierBillNo.default(""),
    cost,
  })
  .refine(
    (receipt) => Boolean(receipt.supplierName) === Boolean(receipt.supplierBillNo),
    "Enter both supplier and supplier bill number, or leave both blank.",
  );

export const inventoryUpdateSchema = inventorySchema.extend({
  quantity: z
    .number()
    .min(0, "Quantity cannot be negative.")
    .max(999_999, "Quantity is too large."),
  supplierName,
  supplierBillNo,
  cost: cost.optional(),
});

export const barcodeStartingSchema = z.object({
  starting: z
    .string()
    .trim()
    .min(1, "Enter a starting number.")
    .max(40, "Starting number or product code is too long."),
});

export const barcodeQuantitySchema = z.object({
  quantity: z
    .number()
    .int("Label count must be a whole number.")
    .min(1, "Print at least one label.")
    .max(200, "Print at most 200 labels."),
});

export const barcodeSchema = barcodeStartingSchema.extend(barcodeQuantitySchema.shape);

export type InventoryInput = z.infer<typeof inventorySchema>;

export const INVENTORY_SORTS = [
  { id: "latest", label: "Latest added" },
  { id: "oldest", label: "Oldest added" },
  { id: "number-asc", label: "Inventory no. A to Z" },
  { id: "number-desc", label: "Inventory no. Z to A" },
  { id: "quantity-desc", label: "Quantity high to low" },
  { id: "quantity-asc", label: "Quantity low to high" },
  { id: "status-asc", label: "Status A to Z" },
] as const;

export type InventorySort = (typeof INVENTORY_SORTS)[number]["id"];

export function quantityForUnit(unit: Unit, value: number): string | null {
  if (unit === "NO" && !Number.isInteger(value)) return "NO must be a whole number.";
  const decimals = value.toString().split(".")[1]?.length ?? 0;
  if (decimals > 3) return "Quantity can have at most 3 decimal places.";
  return null;
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function quantityAfterSale(onHand: number, sold: number): number {
  return round3(onHand - sold);
}

export function quantityAfterReturn(onHand: number, returned: number): number {
  return round3(onHand + returned);
}

export const PIECE_LABEL_LIMIT = 200;

export function slipPlan(
  unit: Unit,
  quantity: number,
  inventoryNo: string,
): { count: number; each: number } | string {
  const typed = inventoryNo.trim().length > 0;
  if (unit === "NO" && !typed && Number.isInteger(quantity) && quantity > 1) {
    if (quantity > PIECE_LABEL_LIMIT) return "Print at most 200 labels.";
    return { count: quantity, each: 1 };
  }
  return { count: 1, each: quantity };
}

export function nextInventoryNo(existing: readonly string[]): string {
  let max = 0;
  let prefix = "";
  let width = 0;
  for (const value of existing) {
    const match = /^(\D*)(\d+)$/.exec(value.trim());
    if (!match?.[2]) continue;
    const parsed = Number(match[2]);
    const nextPrefix = match[1] ?? "";
    if (!Number.isSafeInteger(parsed)) continue;
    if (parsed < max) continue;
    if (parsed === max && prefix && !nextPrefix) continue;
    max = parsed;
    prefix = nextPrefix;
    width = match[2].length;
  }
  const next = String(max + 1);
  if (!prefix) return next;
  return prefix + next.padStart(Math.max(width, next.length), "0");
}

export type PurchaseLine = {
  legacyId?: number;
  inventoryRange?: [string, string];
  date: string;
  productId: string;
  productCode: string;
  groupName: string;
  productName: string;
  unit: Unit;
  quantity: number;
  inventoryNos: string[];
  supplierName: string;
  supplierBillNo: string;
  cost: number | null;
};

export type PurchaseRow = {
  createdAt: string;
  inventoryNo: string;
  productId: string;
  quantity: number;
  supplierName: string;
  supplierBillNo: string;
  cost: number | null;
};

const day = /^\d{4}-\d{2}-\d{2}$/;

export function shopDate(value: string | Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(value));
}

export function kolkataBounds(from: string, to: string): { start: string; end: string } | null {
  if (!day.test(from) || !day.test(to) || from > to) return null;
  return { start: `${from}T00:00:00+05:30`, end: `${nextCalendarDay(to)}T00:00:00+05:30` };
}

export function groupPurchases(
  rows: readonly PurchaseRow[],
  products: ReadonlyMap<string, { code: string; name: string; groupName: string; unit: Unit }>,
): PurchaseLine[] {
  const grouped = new Map<string, PurchaseLine>();
  for (const row of rows) {
    const product = products.get(row.productId);
    if (!product) continue;
    const date = shopDate(row.createdAt);
    const supplierName = row.supplierName.trim();
    const supplierBillNo = row.supplierBillNo.trim();
    const key = `${date}\u0000${row.productId}\u0000${supplierName}\u0000${supplierBillNo}`;
    const current = grouped.get(key);
    const lineCost = row.cost == null ? null : Math.round(row.quantity * row.cost * 100) / 100;
    if (current) {
      current.quantity = Math.round((current.quantity + row.quantity) * 1000) / 1000;
      current.inventoryNos.push(row.inventoryNo);
      if (lineCost != null) current.cost = Math.round(((current.cost ?? 0) + lineCost) * 100) / 100;
    } else {
      grouped.set(key, {
        date,
        productId: row.productId,
        productCode: product.code,
        groupName: product.groupName,
        productName: product.name,
        unit: product.unit,
        quantity: row.quantity,
        inventoryNos: [row.inventoryNo],
        supplierName,
        supplierBillNo,
        cost: lineCost,
      });
    }
  }
  return [...grouped.values()].sort(
    (a, b) => b.date.localeCompare(a.date) || a.productCode.localeCompare(b.productCode),
  );
}

export function purchaseInventoryLabel(row: PurchaseLine): string {
  if (!row.inventoryRange) return formatPurchaseNumbers(row.inventoryNos);
  const [first, last] = row.inventoryRange;
  return first === last ? first || "—" : `${first} – ${last}`;
}

export function formatPurchaseNumbers(numbers: readonly string[]): string {
  if (numbers.length === 0) return "—";
  const only = numbers[0];
  if (numbers.length === 1) return only ?? "—";
  const parsed = numbers.flatMap((value) => {
    const match = /^(\D*)(\d+)$/.exec(value.trim());
    if (!match?.[2]) return [];
    const n = Number(match[2]);
    if (!Number.isSafeInteger(n)) return [];
    return [{ prefix: match[1] ?? "", n, raw: value.trim() }];
  });
  if (parsed.length !== numbers.length) return `${numbers.length} numbers`;
  const sorted = [...parsed].sort((a, b) => a.n - b.n);
  const prefix = sorted[0]?.prefix;
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  if (!first || !last || sorted.some((item) => item.prefix !== prefix))
    return `${numbers.length} numbers`;
  const unique = new Set(sorted.map((item) => item.n));
  if (unique.size === numbers.length && last.n - first.n + 1 === numbers.length) {
    return first.n === last.n ? first.raw : `${first.raw} – ${last.raw}`;
  }
  return `${numbers.length} numbers`;
}

function nextCalendarDay(value: string): string {
  const [year, month, date] = value.split("-").map(Number);
  const next = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1));
  next.setUTCDate(next.getUTCDate() + 1);
  return next.toISOString().slice(0, 10);
}

export function barcodeNumbers(starting: string, count: number): string[] {
  const match = /^(\D*)(\d+)$/.exec(starting.trim());
  if (!match?.[2]) return [];
  const origin = Number(match[2]);
  if (!Number.isSafeInteger(origin) || !Number.isSafeInteger(origin + count - 1)) return [];
  const prefix = match[1] ?? "";
  const width = match[2].length;
  const numbers: string[] = [];
  for (let offset = 0; offset < count; offset += 1) {
    const next = String(origin + offset);
    numbers.push(prefix + next.padStart(Math.max(width, next.length), "0"));
  }
  return numbers;
}

export type StockBarcodePlan =
  { numbers: string[]; repeatsStartingNumber: boolean } | { error: string };

export type BarcodeRangeRecord = {
  inventory_no: string;
  product_id: string;
  quantity: number | string;
  status: string;
};

/** Plan labels for one stock record. Only the explicitly reviewed legacy lots and rolls share a barcode. */
export function planStockBarcodeLabels(input: {
  inventoryNo: string;
  unit: Unit;
  groupName: string;
  availableQuantity: number;
  requestedCount?: number;
}): StockBarcodePlan {
  const inventoryNo = input.inventoryNo.trim();
  const quantity = Number(input.availableQuantity);
  if (!Number.isFinite(quantity) || quantity <= 0)
    return { error: "No stock remains on this inventory number." };
  if (input.unit === "NO" && !Number.isInteger(quantity))
    return { error: "Piece stock must have a whole-number quantity before labels can be printed." };

  const repeatsStartingNumber =
    sharedLotInventoryNumbers.has(inventoryNo.toUpperCase()) ||
    input.unit === "MT" ||
    input.groupName.toUpperCase() === "FABRICS";
  const count = input.requestedCount ?? (repeatsStartingNumber ? 1 : quantity);
  if (!Number.isSafeInteger(count) || count < 1)
    return { error: "Enter a whole-number label count greater than zero." };
  if (count > 200)
    return { error: `This inventory number needs ${count} labels. Print up to 200 at a time.` };
  if (input.unit === "NO" && count > quantity)
    return { error: `This inventory number has ${quantity} units available.` };

  if (repeatsStartingNumber)
    return { numbers: Array.from({ length: count }, () => inventoryNo), repeatsStartingNumber };

  const numbers = barcodeNumbers(inventoryNo, count);
  if (numbers.length !== count)
    return { error: "This inventory number cannot count up for that many labels." };
  return { numbers, repeatsStartingNumber };
}

export function barcodeRangeProblem(
  numbers: string[],
  rows: readonly BarcodeRangeRecord[],
  productId: string,
): string | null {
  const byNumber = new Map(rows.map((row) => [row.inventory_no.toUpperCase(), row]));
  const unavailable = numbers.find((number) => {
    const row = byNumber.get(number.toUpperCase());
    return !row || row.status !== "available" || Number(row.quantity) <= 0;
  });
  if (unavailable)
    return `Barcode range reaches ${unavailable}, which has no available stock. Use a product code to select saved labels.`;
  const otherProduct = numbers.find(
    (number) => byNumber.get(number.toUpperCase())?.product_id !== productId,
  );
  if (otherProduct)
    return `Barcode range reaches ${otherProduct}, assigned to another product. Use a product code to select saved labels.`;
  return null;
}

export function zodMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}
