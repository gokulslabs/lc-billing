import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { readAll, readIn } from "@/server/read-all";

// The immutable audit entry identifies the bills explicitly corrected by the shop.
// A paid status alone is insufficient evidence for a historical correction.
const auditClient = supabaseAdmin as unknown as SupabaseClient;
const correctionAction = "historical_open_to_paid_status_correction";
const correctionActions = [correctionAction, "historical_paid_status_correction"];
const detailSchema = z.object({ invoice_ids: z.array(z.string().uuid()) });
let idsCache: { until: number; value: Promise<Set<string>> } | undefined;
let balancesCache: { until: number; value: Promise<HistoricalBalance[]> } | undefined;
const cacheMs = 60_000;

export type HistoricalBalance = {
  id: string;
  customerId: string;
  billedOn: string;
  amount: number;
};

export function invalidateHistoricalBalances() {
  balancesCache = undefined;
  idsCache = undefined;
}

export function historicalPaidIds(): Promise<Set<string>> {
  if (idsCache && idsCache.until > Date.now()) return idsCache.value;
  const value = (async () => {
    const result = await readAll<{ action: string; record_id: string | null; detail: unknown }>(
      (from, to) =>
        auditClient
          .from("shop_audit")
          .select("action, record_id, detail")
          .in("action", [...correctionActions, "historical_paid_reopened"])
          .order("at")
          .order("id")
          .range(from, to),
    );
    if (!result || result.truncated) throw new Error("Could not read historical bill corrections.");
    const ids = new Set<string>();
    for (const row of result.rows) {
      if (row.action === "historical_paid_reopened" && row.record_id) {
        ids.delete(row.record_id);
        continue;
      }
      if (!correctionActions.includes(row.action)) continue;
      const detail = detailSchema.safeParse(row.detail);
      if (!detail.success) throw new Error("Invalid historical bill correction.");
      for (const id of detail.data.invoice_ids) ids.add(id);
    }
    return ids;
  })();
  idsCache = { until: Date.now() + cacheMs, value };
  void value.catch(() => {
    if (idsCache?.value === value) idsCache = undefined;
  });
  return value;
}

export function historicalBalanceAmount(
  net: number,
  collected: number,
  returnCredit: number,
): number {
  return (
    Math.max(
      0,
      Math.round(net * 100) - Math.round(collected * 100) - Math.round(returnCredit * 100),
    ) / 100
  );
}

export function historicalBalances(): Promise<HistoricalBalance[]> {
  if (balancesCache && balancesCache.until > Date.now()) return balancesCache.value;
  const value = (async () => {
    const ids = [...(await historicalPaidIds())];
    const bills = await readIn<{ id: string; customer_id: string; billed_on: string }>(
      ids,
      (chunk, from, to) =>
        supabaseAdmin
          .from("invoices")
          .select("id, customer_id, billed_on")
          .in("id", chunk)
          .eq("status", "paid")
          .order("id")
          .range(from, to),
    );
    if (!bills) throw new Error("Could not read corrected bills.");
    const amounts = await readIn<{
      invoice_id: string;
      net: number | string;
      collected: number | string;
      return_credit: number | string;
    }>(
      bills.map((bill) => bill.id),
      (chunk, from, to) =>
        supabaseAdmin.rpc("shop_bill_breakdown", { p_ids: chunk }).range(from, to),
    );
    if (!amounts) throw new Error("Could not total corrected bills.");
    const totals = new Map(amounts.map((row) => [row.invoice_id, row]));
    return bills.flatMap((bill) => {
      const money = totals.get(bill.id);
      if (!money) throw new Error("A corrected bill is missing its totals.");
      const amount = historicalBalanceAmount(
        Number(money.net),
        Number(money.collected),
        Number(money.return_credit),
      );
      return amount > 0
        ? [{ id: bill.id, customerId: bill.customer_id, billedOn: bill.billed_on, amount }]
        : [];
    });
  })();
  balancesCache = { until: Date.now() + cacheMs, value };
  void value.catch(() => {
    if (balancesCache?.value === value) balancesCache = undefined;
  });
  return value;
}

export function correctionTotal(
  rows: HistoricalBalance[],
  predicate: (row: HistoricalBalance) => boolean,
) {
  return (
    rows.reduce((sum, row) => sum + (predicate(row) ? Math.round(row.amount * 100) : 0), 0) / 100
  );
}

function subtract(value: unknown, amount: number) {
  return Math.max(0, Math.round((Number(value ?? 0) - amount) * 100) / 100);
}

// The database reports include all unpaid ledger balances. Historical corrections
// reduce outstanding balances only, leaving receipt totals and payment methods intact.
export function correctAdvancedReport(
  report: Record<string, unknown>,
  section: string,
  asOf: string,
  rows: HistoricalBalance[],
) {
  const eligible = rows.filter((row) => row.billedOn <= asOf);
  if (section === "overview" && report["summary"] && typeof report["summary"] === "object") {
    const summary = report["summary"] as Record<string, unknown>;
    summary["outstanding_balance"] = subtract(
      summary["outstanding_balance"],
      correctionTotal(eligible, () => true),
    );
  }
  if (section === "customers") {
    const amounts = new Map<string, number>();
    for (const row of eligible)
      amounts.set(
        row.customerId,
        (amounts.get(row.customerId) ?? 0) + Math.round(row.amount * 100),
      );
    for (const key of ["rows", "topSpend", "topVisitDays", "topBills"]) {
      if (!Array.isArray(report[key])) continue;
      for (const item of report[key] as Record<string, unknown>[]) {
        item["outstanding"] = subtract(
          item["outstanding"],
          (amounts.get(String(item["id"])) ?? 0) / 100,
        );
      }
    }
  }
  if (section === "sales" && report["aging"] && typeof report["aging"] === "object") {
    const aging = report["aging"] as Record<string, unknown>;
    const end = Date.parse(`${asOf}T00:00:00Z`);
    for (const [key, min, max] of [
      ["0_30", 0, 30],
      ["31_60", 31, 60],
      ["61_90", 61, 90],
      ["over_90", 91, Infinity],
    ] as const) {
      const amount = correctionTotal(eligible, (row) => {
        const days = Math.round((end - Date.parse(`${row.billedOn}T00:00:00Z`)) / 86_400_000);
        return days >= min && days <= max;
      });
      aging[key] = subtract(aging[key], amount);
    }
  }
  return report;
}

export function correctDailyDue(
  report: Record<string, unknown>,
  date: string,
  rows: HistoricalBalance[],
  close = false,
) {
  const matches = rows.filter((row) => row.billedOn === date);
  const amount = correctionTotal(matches, () => true);
  const key = close ? "due" : "dueOnToday";
  report[key] = subtract(report[key], amount);
  if (close) report["unpaid"] = subtract(report["unpaid"], matches.length);
  return report;
}

export async function recordHistoricalReopen(id: string, actor: string, reason: string) {
  const { error } = await auditClient.from("shop_audit").insert({
    actor_id: actor,
    action: "historical_paid_reopen_requested",
    record_table: "invoices",
    record_id: id,
    detail: { reason },
  });
  if (error) throw new Error("Could not record the bill correction.");
}

export async function recordHistoricalReopened(id: string, actor: string, reason: string) {
  const { error } = await auditClient.from("shop_audit").insert({
    actor_id: actor,
    action: "historical_paid_reopened",
    record_table: "invoices",
    record_id: id,
    detail: { reason },
  });
  return !error;
}
