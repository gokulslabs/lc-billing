import { z } from "zod";
import { customerSchema } from "@/lib/customers";
import { stitchingOrderSchema } from "@/lib/stitching";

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

export const checkoutTailoringSchema = stitchingOrderSchema
  .omit({ customerId: true, orderedOn: true, status: true, billNo: true, masterId: true })
  .extend({
    deliveryOn: z.iso.date({ error: "Choose a due date." }),
    amount: money,
  });

export const postedInvoiceTailoringSchema = z.object({
  customerId: z.uuid(),
  idempotencyKey: z.uuid(),
  details: checkoutTailoringSchema,
});

export type CheckoutTailoring = z.infer<typeof checkoutTailoringSchema>;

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

      .max(100, "Use at most 100 items per invoice."),
    tailoring: z
      .array(z.object({ orderId: z.string().uuid(), rate: money }))
      .max(100)
      .optional(),
    newTailoring: z.array(checkoutTailoringSchema).max(100).optional(),
    discount: money,
    total: money,
    received: money,
    paymentMode: z.enum([...CHECKOUT_PAYMENT_MODES, "DUE"]),
    idempotencyKey: z.string().uuid(),
  })
  .superRefine((value, ctx) => {
    const tailoring = value.tailoring ?? [];
    const lineCount = value.lines.length + tailoring.length + (value.newTailoring?.length ?? 0);
    if (lineCount === 0 || lineCount > 100) {
      ctx.addIssue({
        code: "custom",
        message: "Add between 1 and 100 stock items or tailoring orders.",
      });
    }
    if (new Set(tailoring.map(({ orderId }) => orderId)).size !== tailoring.length) {
      ctx.addIssue({ code: "custom", message: "A tailoring order can only be added once." });
    }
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
