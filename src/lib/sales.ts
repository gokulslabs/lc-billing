import { z } from "zod";

export const NEW_COUNTER_FROM = "2026-10-26";
// Stitching board and the morning cards start here. Older orders stay on the orders list.

export function billBook(billedOn: string): "new" | "old" {
  return billedOn < NEW_COUNTER_FROM ? "old" : "new";
}

export const PAYMENT_MODES = [
  "CASH",
  "UPI",
  "CHEQUE",
  "IMPS/NEFT",
  "SALES RETURN",
  "CARD",
  "PENDING",
  "GIFT",
] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number] | "MAINTENANCE";

const PAYMENT_MODE_LABELS: Record<PaymentMode, string> = {
  CASH: "Cash",
  UPI: "UPI",
  CHEQUE: "Cheque",
  "IMPS/NEFT": "IMPS/NEFT",
  "SALES RETURN": "Sales return",
  CARD: "Card",
  PENDING: "Pending",
  // Keep old entries readable after the option is removed from new collections.
  MAINTENANCE: "Maintenance",
  GIFT: "Gift",
};

export function paymentModeLabel(mode: string | null): string {
  if (!mode) return "Not recorded";
  return PAYMENT_MODE_LABELS[mode as PaymentMode] ?? "Not recorded";
}

export function isPendingPayment(mode: string | null | undefined): boolean {
  return mode === "PENDING";
}

export function isCollection(mode: string | null | undefined) {
  return !isPendingPayment(mode) && mode !== "SALES RETURN";
}

export function paymentTotals(payments: readonly { amount: number; mode: string | null }[]) {
  let received = 0;
  let credits = 0;
  for (const { amount, mode } of payments) {
    if (mode === "SALES RETURN") credits += Math.round(amount * 100);
    else if (isCollection(mode)) received += Math.round(amount * 100);
  }
  return { collected: received / 100, returnCredit: credits / 100 };
}

export function billSettlement(
  total: number,
  collected: number,
  returnCredit: number,
  stored: string,
  historicalPaid = false,
) {
  const settled = Math.round(collected * 100) + Math.round(returnCredit * 100);
  const remaining = Math.round(total * 100) - settled;
  const corrected = historicalPaid && stored === "paid";
  return {
    collected,
    returnCredit,
    balance: corrected ? 0 : Math.max(0, remaining) / 100,
    ...(corrected ? { historicallyPaid: true, historicalPaidAmount: Math.max(0, remaining) / 100 } : {}),
    // A legacy negative bill is an anomaly, not proof of a refund obligation.
    refundDue: total >= 0 && stored !== "cancelled" ? Math.max(0, -remaining) / 100 : 0,
    status: corrected ? ("paid" as const) : paymentStatus(total, settled / 100, stored),
  };
}

export type InvoiceLine = {
  id: string;
  inventoryNo: string;
  productCode: string;
  groupName: string;
  productName: string;
  quantity: number;
  rate: number;
  discount: number;
  amount: number;
  status: string;
  stitchingOrderId?: string;
  stockLinked?: boolean;
  tailoring?: {
    wearer: string | null;
    size: string | null;
    deliveryOn: string | null;
    design: string | null;
  };
};

export type InvoicePayment = {
  id: string;
  amount: number;
  paidOn: string;
  mode: PaymentMode | null;
  showroom: string | null;
};

export type InvoiceSummary = {
  id: string;
  billNo: string;
  customerId: string;
  customerName: string;
  billedOn: string;
  status: string;
  remarks: string | null;
  gross: number;
  discount: number;
  total: number;
  collected: number;
  returnCredit: number;
  historicallyPaid?: boolean;
  historicalPaidAmount?: number;
  refundDue: number;
  balance: number;
};

export type InvoiceListRow = InvoiceSummary & {
  itemCount: number | null;
  paymentModes: string[];
  customerPhone: string | null;
};

export const BILL_SORTS = [
  "date",
  "bill",
  "customer",
  "gross",
  "discount",
  "net",
  "collected",
  "balance",
] as const;
export type BillSort = (typeof BILL_SORTS)[number];
export const BILL_PAYS = ["all", "unpaid", "paid"] as const;
export type BillPay = (typeof BILL_PAYS)[number];

export function paymentStatus(
  net: number,
  collected: number,
  stored: string,
): "open" | "partial" | "paid" | "cancelled" | "draft" {
  if (stored === "cancelled") return "cancelled";
  const balance = Math.round((net - collected) * 100) / 100;
  if (collected > 0.001 && balance <= 0.001) return "paid";
  if (collected > 0.001 && balance > 0.001) return "partial";
  if (stored === "draft" && net <= 0.001 && collected <= 0.001) return "draft";
  return "open";
}

export function billStatusLabel(status: string): string {
  if (status === "paid") return "Paid";
  if (status === "partial") return "Partially paid";
  if (status === "cancelled") return "Cancelled";
  if (status === "draft") return "Draft";
  return "Open";
}

export function selectBills(
  rows: readonly InvoiceSummary[],
  pay: BillPay,
  sort: BillSort,
  direction: "asc" | "desc",
): InvoiceSummary[] {
  const filtered = rows.filter((row) => {
    if (row.status === "draft") return false;
    if (pay === "all") return true;
    if (row.status === "cancelled") return false;
    const unpaid = row.balance > 0.001;
    return pay === "unpaid" ? unpaid : !unpaid;
  });
  const sign = direction === "asc" ? 1 : -1;
  return [...filtered].sort(
    (a, b) =>
      compareBills(a, b, sort) * sign ||
      a.billNo.localeCompare(b.billNo, undefined, { numeric: true }),
  );
}

function compareBills(a: InvoiceSummary, b: InvoiceSummary, sort: BillSort): number {
  if (sort === "date")
    return (
      a.billedOn.localeCompare(b.billedOn) ||
      a.billNo.localeCompare(b.billNo, undefined, { numeric: true })
    );
  if (sort === "bill") return a.billNo.localeCompare(b.billNo, undefined, { numeric: true });
  if (sort === "customer") return a.customerName.localeCompare(b.customerName);
  if (sort === "gross") return a.gross - b.gross;
  if (sort === "discount") return a.discount - b.discount;
  if (sort === "collected") return a.collected - b.collected;
  if (sort === "balance") return a.balance - b.balance;
  return a.total - b.total;
}

export type InvoiceDetail = InvoiceSummary & {
  lines: InvoiceLine[];
  payments: InvoicePayment[];
  customerPhone: string;
};

export type InvoiceItem = {
  id: string;
  billNo: string;
  billedOn: string;
  customerName: string;
  inventoryNo: string;
  productCode: string;
  groupName: string;
  productName: string;
  quantity: number;
  rate: number;
  amount: number;
};

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter a valid date.");

export const createInvoiceSchema = z.object({
  customerId: z.string().uuid("Choose a customer."),
});

export const assignCustomerSchema = z.object({
  customerId: z.string().uuid("Choose a customer."),
});

export const invoiceLineSchema = z.object({
  inventoryNo: z
    .string()
    .trim()
    .min(1, "Enter an inventory number.")
    .max(40, "Inventory number is too long."),
  quantity: z.number().positive("Enter a quantity.").max(999_999, "Quantity is too large."),
  rate: z
    .number()
    .min(0, "Rate cannot be negative.")
    .max(9_999_999, "Rate is too large.")
    .optional(),
  discountPercent: z
    .number()
    .min(0, "Discount cannot be negative.")
    .max(100, "Discount cannot pass 100.")
    .optional(),
  extraOff: z
    .number()
    .min(0, "Extra off cannot be negative.")
    .max(9_999_999, "Extra off is too large.")
    .optional(),
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
});

export const replaceInvoiceLineSchema = invoiceLineSchema.extend({
  idempotencyKey: z.string().trim().min(8).max(80),
  customerId: z.uuid(),
  expectedQuantity: z.number().positive(),
  expectedAmount: z.number().nonnegative(),
});

export const editInvoiceLinePriceSchema = z.object({
  rate: z.number().min(0).max(9_999_999),
  discount: z.number().min(0).max(9_999_999_999),
  expectedQuantity: z.number().positive(),
  expectedRate: z.number().nonnegative(),
  expectedAmount: z.number().nonnegative(),
  idempotencyKey: z.string().trim().min(8).max(80),
});

export const returnLineSchema = z.object({
  quantity: z.number().positive("Enter a quantity.").max(999_999, "Quantity is too large."),
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
});

export const invoiceDiscountSchema = z.object({
  discount: z
    .number()
    .min(0, "Discount cannot be negative.")
    .max(9_999_999, "Discount is too large."),
});

export const removePaymentSchema = z.object({
  reason: z.string().trim().min(1, "Enter a reason.").max(300, "Reason is too long."),
});

export const cancelInvoiceSchema = z.object({
  remarks: z.string().trim().min(1, "Enter a reason.").max(300, "Reason is too long."),
});

export const paymentSchema = z.object({
  amount: z.number().positive("Enter an amount.").max(9_999_999, "Amount is too large."),
  paidOn: day,
  mode: z.enum(PAYMENT_MODES, { message: "Choose a payment method." }),
  showroom: z.string().trim().max(80, "Showroom is too long."),
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
});

export function nextBillNo(existing: readonly string[]): string {
  let max = 0;
  for (const value of existing) {
    if (!/^\d+$/.test(value)) continue;
    const parsed = Number(value);
    if (Number.isSafeInteger(parsed)) max = Math.max(max, parsed);
  }
  return String(max + 1);
}

export function lineAmount(quantity: number, rate: number): number {
  const paise = Math.round((Math.round(quantity * 1000) * Math.round(rate * 100)) / 1000);
  return paise / 100;
}

export function priceLine(
  quantity: number,
  catalogueRate: number,
  groupPercent: number,
  typedRate?: number,
  extraOff?: number,
  discountPercent?: number,
): { rate: number; amount: number } {
  const rate = typedRate == null ? catalogueRate : typedRate;
  const percent = discountPercent == null ? groupPercent : discountPercent;
  const priced = applyGroupDiscount(quantity, rate, percent);
  const extra =
    extraOff == null || extraOff <= 0
      ? 0
      : Math.min(priced.amount, Math.round(extraOff * 100) / 100);
  return { rate, amount: Math.round((priced.amount - extra) * 100) / 100 };
}

export function returnQuantity(
  lineQty: number,
  lineAmountValue: number,
  giveBack: number,
): { quantity: number; amount: number } | string {
  if (!(giveBack > 0)) return "Enter a quantity to return.";
  if (giveBack > lineQty + 0.0001) return "That is more than this line.";
  if (giveBack >= lineQty - 0.0001) return { quantity: 0, amount: 0 };
  const quantity = Math.round((lineQty - giveBack) * 1000) / 1000;
  const amount =
    lineQty === 0 ? 0 : Math.round(((lineAmountValue * quantity) / lineQty) * 100) / 100;
  return { quantity, amount };
}

export function applyGroupDiscount(
  quantity: number,
  rate: number,
  percent: number,
): { gross: number; discount: number; amount: number } {
  const gross = lineAmount(quantity, rate);
  const share = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  const discount = Math.round(gross * share) / 100;
  return { gross, discount, amount: Math.round((gross - discount) * 100) / 100 };
}

export function collectionProblem(balance: number, amount: number): string | null {
  if (amount > Math.round(balance * 100) / 100 + 0.001) return "Amount is more than the balance.";
  return null;
}

export function shopToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());
}

export function shopDateLabel(date = new Date()): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).format(date);
}

export function shopGreeting(date = new Date()): string {
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: "Asia/Kolkata",
      hour: "numeric",
      hourCycle: "h23",
    }).format(date),
  );
  return hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
}

export function zodMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}
