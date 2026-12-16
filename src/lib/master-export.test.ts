import { expect, it, vi } from "vitest";
import { loadMasterExportFrom } from "./master-export";

vi.mock("@/lib/api", () => ({ apiFetch: vi.fn() }));

it("exports saved ledger, attendance and measurement values, separating credits and promises", async () => {
  const get = async <T>(path: string): Promise<T> => {
    const records = {
      expenses: [
        { id: "expense", sheet: "ledger", details: { cells: ["Courier", "75", "25"] } },
        { id: "target", sheet: "target", details: { cells: ["5"] } },
      ],
      attendance: [{ employee_id: "member", work_date: "2026-12-16", status: "present" }],
      profiles: [
        { id: "card", customer_id: "customer", measurements: [{ label: "Waist", value: "36+4" }] },
      ],
      measurements: [{ id: "entry", order_id: "order", label: "Neck", value: "9.5" }],
      payments: [
        { mode: "UPI", amount: 40 },
        { mode: "SALES RETURN", amount: 10 },
        { mode: "PENDING", amount: 50 },
      ],
      returns: [{ bill_no: "2", line_value_removed: 90 }],
    };
    return (
      path === "/api/export-records"
        ? records
        : {
            customers: [],
            products: [],
            groups: [],
            employees: [],
            purchases: [],
            invoices: [],
            items: [],
            orders: [{ id: "order", orderNo: "123" }],
            garments: [],
            processes: [],
          }
    ) as T;
  };
  const sheets = await loadMasterExportFrom(get);
  const rows = (name: string) => sheets.find((sheet) => sheet.name === name)!.rows;
  expect(rows("Expenses")[0]).toContain("Courier");
  expect(rows("Targets")[0]).toContain("target");
  expect(rows("Attendance")[0]).toContain("present");
  expect(rows("Family measurements")[0]).toContain("36+4");
  expect(rows("Measurements")[0]).toEqual(expect.arrayContaining(["123", "9.5"]));
  expect(rows("Returned items")[0]).toContain(90);
  expect(rows("Payments").map((row) => row[5])).toEqual([40]);
  expect(rows("Return credits").map((row) => row[5])).toEqual([10]);
  expect(rows("Pending promises").map((row) => row[5])).toEqual([50]);
});
