import { describe, expect, it } from "vitest";
import {
  correctAdvancedReport,
  correctDailyDue,
  correctionTotal,
  historicalBalanceAmount,
  type HistoricalBalance,
} from "./historical-bills";

const rows: HistoricalBalance[] = [
  { id: "a", customerId: "customer-a", billedOn: "2026-12-20", amount: 100.25 },
  { id: "b", customerId: "customer-a", billedOn: "2026-11-10", amount: 200 },
  { id: "c", customerId: "customer-b", billedOn: "2026-08-01", amount: 50 },
  { id: "d", customerId: "customer-b", billedOn: "2027-01-01", amount: 300 },
];

describe("historical bill corrections", () => {
  it("keeps recorded collections and return credits separate", () => {
    expect(historicalBalanceAmount(1000, 200, 50)).toBe(750);
    expect(historicalBalanceAmount(10.15, 5.1, 0.05)).toBe(5);
    expect(historicalBalanceAmount(100, 120, 0)).toBe(0);
    expect(correctionTotal(rows, (row) => row.customerId === "customer-a")).toBe(300.25);
  });

  it("adjusts outstanding through the report date without changing collections", () => {
    const report = { summary: { outstanding_balance: 400.25, collected: 700 } };
    expect(correctAdvancedReport(report, "overview", "2026-12-31", rows)).toEqual({
      summary: { outstanding_balance: 50, collected: 700 },
    });
  });

  it("adjusts customer balances in all returned lists", () => {
    const report = {
      rows: [{ id: "customer-a", outstanding: 310.25 }],
      topSpend: [{ id: "customer-a", outstanding: 310.25 }],
      topBills: [{ id: "customer-b", outstanding: 50 }],
    };
    expect(correctAdvancedReport(report, "customers", "2026-12-31", rows)).toEqual({
      rows: [{ id: "customer-a", outstanding: 10 }],
      topSpend: [{ id: "customer-a", outstanding: 10 }],
      topBills: [{ id: "customer-b", outstanding: 0 }],
    });
  });

  it("corrects aging and daily due without changing receipt totals", () => {
    const report = { aging: { "0_30": 110.25, "31_60": 205, "61_90": 0, over_90: 60 } };
    expect(correctAdvancedReport(report, "sales", "2026-12-31", rows)).toEqual({
      aging: { "0_30": 10, "31_60": 5, "61_90": 0, over_90: 10 },
    });
    expect(
      correctDailyDue({ due: 110.25, unpaid: 2, collected: 800 }, "2026-12-20", rows, true),
    ).toEqual({ due: 10, unpaid: 1, collected: 800 });
    expect(correctDailyDue({ dueOnToday: 110.25 }, "2026-12-20", rows)).toEqual({ dueOnToday: 10 });
  });
});
