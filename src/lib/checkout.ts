import { z } from "zod";
import { customerSchema } from "@/lib/customers";

export const CHECKOUT_PAYMENT_MODES = [
  "CASH",
  "UPI",
  "CARD",
  "IMPS/NEFT",
  "CHEQUE",
  "GIFT",
] as const;
const money = z
  .number()
  .min(0, "Enter a positive amount or zero.")
  .max(9_999_999, "Amount is too large.")
  .refine((value) => Math.round(value * 100) / 100 === value, "Use at most two decimal places.");
const checkoutLine = z.object({
  inventoryNo: z.string().trim().min(1).max(40),
  productId: z.string().uuid(),
  quantity: z.number().positive().max(999_999),
  rate: money,
});

export const checkoutSchema = z
  .object({
    customer: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("existing"), id: z.string().uuid() }),
      customerSchema
        .pick({ name: true, phone: true, address: true })
        .extend({ kind: z.literal("new") }),
      z.object({ kind: z.literal("walk-in") }),
    ]),
    lines: z
      .array(checkoutLine)
      .min(1, "Add at least one item.")
      .max(100, "Use at most 100 items per invoice."),
    discount: money,
    total: money,
    received: money,
    paymentMode: z.enum([...CHECKOUT_PAYMENT_MODES, "DUE"]),
    idempotencyKey: z.string().uuid(),
  })
  .superRefine((value, ctx) => {
    if (new Set(value.lines.map(({ inventoryNo }) => inventoryNo)).size !== value.lines.length) {
      ctx.addIssue({ code: "custom", message: "Combine quantities for each inventory number." });
    }
    if (value.received > value.total || (value.paymentMode === "DUE" && value.received !== 0)) {
      ctx.addIssue({ code: "custom", message: "Check the amount received." });
    }
    if (value.paymentMode !== "DUE" && value.total > 0 && value.received === 0) {
      ctx.addIssue({ code: "custom", message: "Enter the amount received or choose Pay later." });
    }
  });

export type Checkout = z.infer<typeof checkoutSchema>;
