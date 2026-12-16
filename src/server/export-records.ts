import { Hono } from "hono";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { denyUnlessAdmin } from "@/server/guard";
import { readAll } from "@/server/read-all";

export const exportRecords = new Hono<{ Variables: { userId: string } }>();

// Read the saved rows, without the month filters and generated totals used by the screens.
exportRecords.get("/", async (c) => {
  const denied = await denyUnlessAdmin(c);
  if (denied) return denied;
  const records = await loadRecords();
  if (!records)
    return c.json(
      { error: "The export could not load all saved records. No partial workbook was created." },
      500,
    );
  return c.json(records, 200, { "Cache-Control": "no-store" });
});

export type SavedRecords = NonNullable<Awaited<ReturnType<typeof loadRecords>>>;

async function loadRecords() {
  const [expenses, attendance, profiles, measurements, payments, returns] = await Promise.all([
    readAll((from, to) =>
      supabaseAdmin
        .from("expense_records")
        .select("id,sheet,entry_date,category,payee,noncash_method,details")
        .order("entry_date")
        .order("sort_order")
        .order("id")
        .range(from, to),
    ),
    readAll((from, to) =>
      supabaseAdmin
        .from("staff_attendance")
        .select("employee_id,work_date,status,check_in,check_out,note")
        .order("work_date")
        .order("employee_id")
        .range(from, to),
    ),
    readAll((from, to) =>
      supabaseAdmin
        .from("customer_measurement_profiles")
        .select("id,customer_id,person_name,product_id,measurements,updated_at")
        .order("id")
        .range(from, to),
    ),
    readAll((from, to) =>
      supabaseAdmin
        .from("stitching_order_measurements")
        .select("id,order_id,label,value")
        .order("order_id")
        .order("sort_order")
        .order("id")
        .range(from, to),
    ),
    readAll((from, to) =>
      supabaseAdmin
        .from("payments")
        .select("id,invoice_id,mode,showroom,amount,paid_on")
        .order("paid_on")
        .order("id")
        .range(from, to),
    ),
    readAll((from, to) =>
      supabaseAdmin
        .from("invoice_item_returns")
        .select(
          "id,invoice_id,bill_no,returned_on,inventory_no,product_code,product_name,returned_quantity,unit,line_value_removed",
        )
        .order("returned_on")
        .order("id")
        .range(from, to),
    ),
  ]);
  if (
    !expenses ||
    !attendance ||
    !profiles ||
    !measurements ||
    !payments ||
    !returns ||
    [expenses, attendance, profiles, measurements, payments, returns].some((page) => page.truncated)
  ) {
    return null;
  }
  return {
    expenses: expenses.rows,
    attendance: attendance.rows,
    profiles: profiles.rows,
    measurements: measurements.rows,
    payments: payments.rows,
    returns: returns.rows,
  };
}
