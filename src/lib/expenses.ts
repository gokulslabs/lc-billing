export const LEDGER_COLUMNS = [
  "EXPENSES",
  "MAM GPAY / CHEQUE",
  "CASH",
  "INCOME",
  "SALES BILL NO",
  "STITCHING B.NO",
  "CASH",
  "CARD",
  "S/A.C",
  "C/AC",
  "BILL PENDING",
  "PAYMENT STATUS",
  "VISHAL C/A.C",
] as const;
export const TARGET_COLUMNS = [
  "S.NO",
  "DATE",
  "NAMES",
  "ID NO",
  "SALES COUNT",
  "PRICE",
  "PERCENTAGE %",
  "AMOUNT",
] as const;
export type ExpenseRecord = {
  id: string;
  sheet: "ledger" | "target";
  entryDate: string;
  details: string[];
  category?: string | null;
  payee?: string | null;
  noncashMethod?: ExpenseNoncashMethod | null;
};
export const EXPENSE_NONCASH_METHODS = ["upi", "bank-transfer", "cheque", "card"] as const;
export type ExpenseNoncashMethod = (typeof EXPENSE_NONCASH_METHODS)[number];
export const EXPENSE_PAYMENT_LABELS = {
  cash: "Cash",
  upi: "UPI",
  "bank-transfer": "Bank transfer",
  cheque: "Cheque",
  card: "Card",
  unspecified: "Unspecified non-cash",
} as const;
export type ExpensePaymentMethod = keyof typeof EXPENSE_PAYMENT_LABELS;

export const expenseColumns = (sheet: "ledger" | "target") =>
  sheet === "ledger" ? LEDGER_COLUMNS : TARGET_COLUMNS;

export function expenseCellAmount(value: string): number {
  const match = value
    .trim()
    .replace(/^₹\s*/, "")
    .match(/^-?\d[\d,]*(?:\.\d+)?/);
  return match ? Number(match[0].replace(/,/g, "")) : 0;
}

function isImportedFooter(record: ExpenseRecord): boolean {
  const cells = record.details;
  const label = (cells[0] ?? "").trim().toUpperCase();
  const summaryLabel = (cells[5] ?? "").trim().toUpperCase();
  return (
    label === "TOT EXPENSES" ||
    ["CASH RECIPETS", "CASH RECEIPTS", "CASH EXPENSES", "HAND CASH"].includes(summaryLabel)
  );
}

export function isOpeningBalance(record: ExpenseRecord): boolean {
  return (record.details[3] ?? "").trim().toUpperCase() === "OPENING BALANCES";
}

function ledgerDays(records: readonly ExpenseRecord[]) {
  const grouped = new Map<string, ExpenseRecord[]>();
  for (const record of records) {
    if (record.sheet !== "ledger" || isImportedFooter(record)) continue;
    const day = grouped.get(record.entryDate) ?? [];
    day.push(record);
    grouped.set(record.entryDate, day);
  }
  return [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b));
}

/** Returns the cash balance carried into a date, or null until a starting balance exists. */
export function expenseOpeningBalanceBefore(
  records: readonly ExpenseRecord[],
  date: string,
  startingBalance: number | null = null,
): number | null {
  let balance = startingBalance;
  for (const [day, rows] of ledgerDays(records)) {
    if (day >= date) break;
    const opening = rows.find(isOpeningBalance);
    if (opening) balance = expenseCellAmount(opening.details[6] ?? "");
    if (balance === null) continue;
    const expenses = rows.reduce((sum, row) => sum + expenseCellAmount(row.details[2] ?? ""), 0);
    const receipts = rows.reduce(
      (sum, row) => sum + (isOpeningBalance(row) ? 0 : expenseCellAmount(row.details[6] ?? "")),
      0,
    );
    balance += receipts - expenses;
  }
  return balance;
}

/** Adds a display/export-only opening row where a day has no saved opening row. */
export function expenseOpeningBalanceRows(
  records: readonly ExpenseRecord[],
  startingBalance: number | null = null,
): ExpenseRecord[] {
  let balance = startingBalance;
  const generated: ExpenseRecord[] = [];
  for (const [day, rows] of ledgerDays(records)) {
    const opening = rows.find(isOpeningBalance);
    if (opening) balance = expenseCellAmount(opening.details[6] ?? "");
    else if (balance !== null) {
      const details = Array(LEDGER_COLUMNS.length).fill("") as string[];
      details[3] = "OPENING BALANCES";
      details[6] = String(balance);
      generated.push({ id: `opening-${day}`, sheet: "ledger", entryDate: day, details });
    }
    if (balance === null) continue;
    const expenses = rows.reduce((sum, row) => sum + expenseCellAmount(row.details[2] ?? ""), 0);
    const receipts = rows.reduce(
      (sum, row) => sum + (isOpeningBalance(row) ? 0 : expenseCellAmount(row.details[6] ?? "")),
      0,
    );
    balance += receipts - expenses;
  }
  return generated;
}

const money = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const shareLabels = [
  "Mam GPay / Cheque",
  "Cash",
  "Income",
  "Sales bill no",
  "Stitching bill no",
  "Cash receipts",
  "Card",
  "Savings account",
  "Current account",
  "Bill pending",
  "Payment status",
  "Vishal C/A.C",
];

export function expenseWhatsAppUrl(
  records: readonly ExpenseRecord[],
  period: string,
): string | null {
  const rows = records.filter((record) => record.sheet === "ledger" && !isImportedFooter(record));
  if (rows.length === 0) return null;
  const lines = ["Ladies Collections", `Expenses ${period}`];
  let previousDate = "";
  for (const record of rows) {
    if (record.entryDate !== previousDate) {
      lines.push("", record.entryDate.split("-").reverse().join("-"));
      previousDate = record.entryDate;
    }
    lines.push("", (record.details[0] ?? "").trim() || "Entry");
    record.details.slice(1).forEach((value, index) => {
      const text = value.trim();
      if (!text) return;
      const label =
        index === 0 && record.noncashMethod
          ? EXPENSE_PAYMENT_LABELS[record.noncashMethod]
          : shareLabels[index];
      lines.push(`${label}: ${text}`);
    });
  }
  const totals = expenseLedgerTotals(records);
  lines.push(
    "",
    "Tot expenses",
    `Mam GPay / Cheque: ${money.format(totals.gpayCheque)}`,
    `Cash: ${money.format(totals.cashExpenses)}`,
    `Cash receipts: ${money.format(totals.cashReceipts)}`,
    `Card: ${money.format(totals.card)}`,
    `Savings account: ${money.format(totals.savingsAccount)}`,
    `Current account: ${money.format(totals.currentAccount)}`,
    `Vishal C/A.C: ${money.format(totals.vishalCurrentAccount)}`,
    `Bill pending: ${money.format(totals.billPending)}`,
    `Cash expenses: ${money.format(totals.cashExpenses)}`,
    `Hand cash: ${money.format(totals.handCash)}`,
  );
  return `https://wa.me/?text=${encodeURIComponent(lines.join("\n"))}`;
}

export function expenseLedgerTotals(records: readonly ExpenseRecord[]) {
  const totals = {
    gpayCheque: 0,
    cashExpenses: 0,
    cashReceipts: 0,
    card: 0,
    savingsAccount: 0,
    currentAccount: 0,
    vishalCurrentAccount: 0,
    billPending: 0,
    handCash: 0,
  };
  for (const record of records) {
    if (record.sheet !== "ledger" || isImportedFooter(record)) continue;
    const cells = record.details;
    totals.gpayCheque += expenseCellAmount(cells[1] ?? "");
    totals.cashExpenses += expenseCellAmount(cells[2] ?? "");
    totals.cashReceipts += expenseCellAmount(cells[6] ?? "");
    totals.card += expenseCellAmount(cells[7] ?? "");
    totals.savingsAccount += expenseCellAmount(cells[8] ?? "");
    totals.currentAccount += expenseCellAmount(cells[9] ?? "");
    totals.vishalCurrentAccount += expenseCellAmount(cells[12] ?? "");
    totals.billPending += expenseCellAmount(cells[10] ?? "");
  }
  totals.handCash = totals.cashReceipts - totals.cashExpenses;
  return totals;
}

export function expenseListEntry(record: ExpenseRecord) {
  if (record.sheet !== "ledger" || isImportedFooter(record) || isOpeningBalance(record))
    return null;
  const gpayCheque = expenseCellAmount(record.details[1] ?? "");
  const cash = expenseCellAmount(record.details[2] ?? "");
  if (!gpayCheque && !cash) return null;
  const payments: { method: ExpensePaymentMethod; amount: number }[] = [];
  if (cash) payments.push({ method: "cash", amount: cash });
  if (gpayCheque)
    payments.push({ method: record.noncashMethod ?? "unspecified", amount: gpayCheque });
  return {
    record,
    description: record.details[0]?.trim() || "Unspecified",
    gpayCheque,
    cash,
    payments,
    total: (Math.round(gpayCheque * 100) + Math.round(cash * 100)) / 100,
  };
}

export function expensesByCategory(records: readonly ExpenseRecord[]) {
  const groups = new Map<string, { name: string; value: number }>();
  for (const record of records) {
    const entry = expenseListEntry(record);
    if (!entry) continue;
    const name = record.category?.trim() || "Uncategorised";
    const key = name.toLowerCase().replace(/\s+/g, " ");
    const existing = groups.get(key);
    groups.set(key, { name: existing?.name ?? name, value: (existing?.value ?? 0) + entry.total });
  }
  return [...groups.values()].sort((a, b) => b.value - a.value);
}
