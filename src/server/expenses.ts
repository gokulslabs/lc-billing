import { Hono } from "hono";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { requireShop } from "@/server/guard";
import { readAll } from "@/server/read-all";
import type { Json } from "@/integrations/supabase/types";
import {
  EXPENSE_NONCASH_METHODS,
  expenseCellAmount,
  expenseLedgerTotals,
  LEDGER_COLUMNS,
  type ExpenseNoncashMethod,
  type ExpenseRecord,
} from "@/lib/expenses";

type Env = { Variables: { userId: string } };
type Row = {
  id: string;
  sheet: string;
  entry_date: string;
  details: Json;
  category?: string | null;
  payee?: string | null;
  noncash_method?: ExpenseNoncashMethod | null;
};
const baseFields = "id,sheet,entry_date,details";
const categoryFields = `${baseFields},category,payee`;
const expenseFields = `${categoryFields},noncash_method`;
const input = z
  .object({
    sheet: z.enum(["ledger", "target"]),
    entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    details: z.array(z.string().max(300)).max(LEDGER_COLUMNS.length),
    category: z.string().trim().max(80).nullable().optional(),
    payee: z.string().trim().max(120).nullable().optional(),
    noncashMethod: z.enum(EXPENSE_NONCASH_METHODS).nullable().optional(),
  })
  .refine(
    ({ noncashMethod, sheet, details }) =>
      noncashMethod == null || (sheet === "ledger" && Boolean(expenseCellAmount(details[1] ?? ""))),
    { message: "Enter a non-cash amount for the selected payment method." },
  );
const expenses = new Hono<Env>();
expenses.use("*", requireShop);
expenses.get("/", async (c) => {
  const month = c.req.query("month") ?? "";
  const fromDate = c.req.query("from") ?? "";
  const toDate = c.req.query("to") ?? "";
  const range = fromDate || toDate;
  if (
    range
      ? !validDate(fromDate) || !validDate(toDate) || fromDate > toDate
      : !/^\d{4}-\d{2}$/.test(month)
  )
    return c.json({ error: "Choose a valid month or date range." }, 400);
  const list = (fields: string) =>
    readAll<Row>((from, to) => {
      let request = supabaseAdmin
        .from("expense_records")
        .select(fields)
        .gte("entry_date", range ? fromDate : `${month}-01`);
      request = range
        ? request.lte("entry_date", toDate)
        : request.lt("entry_date", nextMonth(month));
      return request
        .order("entry_date")
        .order("sort_order")
        .order("id")
        .range(from, to)
        .overrideTypes<Row[], { merge: false }>();
    });
  let loaded = await list(expenseFields);
  if (!loaded) {
    const probe = await supabaseAdmin.from("expense_records").select("noncash_method").limit(0);
    if (probe.error?.code === "42703") {
      loaded = await list(categoryFields);
      if (!loaded) {
        const categories = await supabaseAdmin
          .from("expense_records")
          .select("category,payee")
          .limit(0);
        if (categories.error?.code === "42703") loaded = await list(baseFields);
      }
    }
  }
  if (!loaded || loaded.truncated) return c.json({ error: "Could not load expenses." }, 500);
  const previousClosingBalance = await closingBalanceBefore(range ? fromDate : `${month}-01`);
  return c.json({ records: loaded.rows.map(record), previousClosingBalance });
});
expenses.post("/", async (c) => {
  const parsed = input.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ error: parsed.error.issues[0]?.message ?? "Enter a valid date and row." }, 400);
  const x = parsed.data;
  const metadata = {
    ...(x.category !== undefined ? { category: x.category || null } : {}),
    ...(x.payee !== undefined ? { payee: x.payee || null } : {}),
    ...(x.noncashMethod !== undefined ? { noncash_method: x.noncashMethod } : {}),
  };
  const { data, error } = await supabaseAdmin
    .from("expense_records")
    .insert({ sheet: x.sheet, entry_date: x.entryDate, details: { cells: x.details }, ...metadata })
    .select(
      x.noncashMethod !== undefined
        ? expenseFields
        : Object.keys(metadata).length
          ? categoryFields
          : baseFields,
    )
    .single()
    .overrideTypes<Row, { merge: false }>();
  if (error?.code === "42703" || error?.code === "PGRST204")
    return c.json({ error: "Expense details need the reporting database update." }, 503);
  if (error || !data)
    return c.json(
      { error: "Could not save the row. Apply the expense_records migration first." },
      500,
    );
  return c.json({ record: record(data as Row) }, 201);
});
expenses.patch("/:id", async (c) => {
  const parsed = input.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success)
    return c.json({ error: parsed.error.issues[0]?.message ?? "Enter a valid date and row." }, 400);
  const x = parsed.data;
  const metadata = {
    ...(x.category !== undefined ? { category: x.category || null } : {}),
    ...(x.payee !== undefined ? { payee: x.payee || null } : {}),
    ...(x.noncashMethod !== undefined ? { noncash_method: x.noncashMethod } : {}),
  };
  const { data, error } = await supabaseAdmin
    .from("expense_records")
    .update({ sheet: x.sheet, entry_date: x.entryDate, details: { cells: x.details }, ...metadata })
    .eq("id", c.req.param("id"))
    .select(
      x.noncashMethod !== undefined
        ? expenseFields
        : Object.keys(metadata).length
          ? categoryFields
          : baseFields,
    )
    .single()
    .overrideTypes<Row, { merge: false }>();
  if (error?.code === "42703" || error?.code === "PGRST204")
    return c.json({ error: "Expense details need the reporting database update." }, 503);
  if (error || !data) return c.json({ error: "Could not update the row." }, 500);
  return c.json({ record: record(data as Row) });
});
expenses.delete("/:id/expense-only", async (c) => {
  const id = z.uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Choose an expense." }, 400);
  const { data, error } = await supabaseAdmin.rpc("shop_delete_expense_only", { p_id: id.data });
  if (error?.code === "PGRST202")
    return c.json({ error: "Expense removal needs the reporting database update." }, 503);
  if (error) return c.json({ error: "Could not remove the expense." }, 500);
  if (!data)
    return c.json({ error: "This row has other ledger entries or was already removed." }, 409);
  return c.json({ ok: true });
});
expenses.delete("/:id", async (c) => {
  const { error } = await supabaseAdmin
    .from("expense_records")
    .delete()
    .eq("id", c.req.param("id"));
  if (error) return c.json({ error: "Could not remove the row." }, 500);
  return c.json({ ok: true });
});
function record(x: Row) {
  const detail =
    x.details && typeof x.details === "object" && !Array.isArray(x.details) ? x.details : {};
  return {
    id: x.id,
    sheet: x.sheet,
    entryDate: x.entry_date,
    details: Array.isArray(detail["cells"]) ? detail["cells"] : [],
    category: x.category ?? null,
    payee: x.payee ?? null,
    noncashMethod: x.noncash_method ?? null,
  };
}
function nextMonth(value: string) {
  const [y, m] = value.split("-").map(Number);
  return new Date(Date.UTC(y ?? 2000, m ?? 1, 1)).toISOString().slice(0, 10);
}
function validDate(value: string) {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  );
}

async function closingBalanceBefore(date: string): Promise<number | null> {
  let cursor = date;
  const laterDays: ExpenseRecord[][] = [];
  for (let attempt = 0; attempt < 370; attempt += 1) {
    const { data: previous, error: previousError } = await supabaseAdmin
      .from("expense_records")
      .select("entry_date")
      .eq("sheet", "ledger")
      .lt("entry_date", cursor)
      .order("entry_date", { ascending: false })
      .limit(1)
      .maybeSingle();
    if (previousError || !previous) return null;
    const day = previous.entry_date;
    const loaded = await readAll<Row>((from, to) =>
      supabaseAdmin
        .from("expense_records")
        .select("id,sheet,entry_date,details")
        .eq("sheet", "ledger")
        .eq("entry_date", day)
        .order("sort_order")
        .range(from, to),
    );
    if (!loaded) return null;
    const rows = loaded.rows.map(record) as ExpenseRecord[];
    const opening = rows.find(
      (row) => (row.details[3] ?? "").trim().toUpperCase() === "OPENING BALANCES",
    );
    if (opening) {
      let balance = expenseLedgerTotals(rows).handCash;
      for (const laterDay of laterDays.reverse()) balance += expenseLedgerTotals(laterDay).handCash;
      return balance;
    }
    laterDays.push(rows);
    cursor = day;
  }
  return null;
}
export { expenses as expenseRoutes };
