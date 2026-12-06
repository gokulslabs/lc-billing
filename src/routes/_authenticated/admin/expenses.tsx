import { Fragment, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Search, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import {
  EXPENSE_NONCASH_METHODS,
  EXPENSE_PAYMENT_LABELS,
  type ExpenseNoncashMethod,
  expenseColumns,
  expenseLedgerTotals,
  expenseListEntry,
  LEDGER_COLUMNS,
  expenseOpeningBalanceBefore,
  expenseOpeningBalanceRows,
  type ExpenseRecord,
} from "@/lib/expenses";
import { expenseExportSheets } from "@/lib/expenses-export";
import { downloadExcel } from "@/lib/excel";
import { formatRupees } from "@/lib/products";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import { shopToday } from "@/lib/sales";
import { MonthYearSelect } from "@/components/app/MonthYearSelect";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export const Route = createFileRoute("/_authenticated/admin/expenses")({
  head: () => ({ meta: [{ title: "Expenses — Ladies Collections" }] }),
  component: ExpensesPage,
});

function ExpensesPage() {
  const [viewDate, setViewDate] = useState(shopToday());
  const [tab, setTab] = useState("expenses");
  const [viewMode, setViewMode] = useState<"day" | "month">("month");
  const [exportFrom, setExportFrom] = useState(() => `${shopToday().slice(0, 7)}-01`);
  const [exportTo, setExportTo] = useState(() => lastDay(shopToday().slice(0, 7)));
  const [editor, setEditor] = useState<ExpenseRecord | "new" | null>(null);
  const month = viewDate.slice(0, 7);
  const query = useQuery({
    queryKey: ["expenses", month],
    queryFn: () =>
      apiFetch<{ records: ExpenseRecord[]; previousClosingBalance: number | null }>(
        `/api/expenses?month=${month}`,
      ),
  });
  const records = query.data?.records ?? [];
  const rows = (sheet: "ledger" | "target") =>
    records.filter((r) => r.sheet === sheet && (viewMode === "month" || r.entryDate === viewDate));
  function showDay(date: string) {
    if (!date) return;
    setViewDate(date);
    setViewMode("day");
    setExportFrom(date);
    setExportTo(date);
  }
  function showMonth(next = month) {
    if (!/^\d{4}-\d{2}$/.test(next)) return;
    if (next !== month) setViewDate(`${next}-01`);
    setViewMode("month");
    setExportFrom(`${next}-01`);
    setExportTo(lastDay(next));
  }
  return (
    <main className="mx-auto w-full min-w-0 max-w-[110rem] space-y-6 p-4 md:p-10">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-semibold">Expenses</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Record shop expenses and review spending by date.
          </p>
        </div>
        <Button type="button" onClick={() => setEditor("new")}>
          <Plus aria-hidden /> Add expense
        </Button>
      </header>
      {tab !== "expenses" ? (
        <div
          aria-label="Expense dates"
          className="flex min-w-0 flex-wrap items-end gap-2 rounded-xl border bg-card p-3 sm:p-4"
        >
          <Button variant="outline" onClick={() => showDay(shiftDay(viewDate, -1))}>
            Previous day
          </Button>
          <label className="w-40 text-sm">
            View date
            <Input
              type="date"
              value={viewDate}
              onChange={(e) => showDay(e.target.value)}
              className="mt-1 w-full"
            />
          </label>
          <label className="w-40 text-sm">
            Month
            <Input
              type="month"
              className="mt-1"
              value={month}
              onChange={(event) => showMonth(event.target.value)}
            />
          </label>
          <Button variant="outline" onClick={() => showDay(shiftDay(viewDate, 1))}>
            Next day
          </Button>
          <Button
            variant={viewMode === "day" && viewDate === shopToday() ? "default" : "outline"}
            onClick={() => showDay(shopToday())}
          >
            Today
          </Button>
          <Button
            variant={viewMode === "month" ? "default" : "outline"}
            onClick={() => showMonth()}
          >
            All month
          </Button>
        </div>
      ) : null}
      <div
        aria-label="Export and share expenses"
        className="flex min-w-0 flex-wrap items-end gap-2"
      >
        <label className="w-40 text-sm">
          Export from
          <Input
            type="date"
            value={exportFrom}
            onChange={(e) => setExportFrom(e.target.value)}
            className="mt-1 w-full"
          />
        </label>
        <label className="w-40 text-sm">
          Export to
          <Input
            type="date"
            value={exportTo}
            onChange={(e) => setExportTo(e.target.value)}
            className="mt-1 w-full"
          />
        </label>
        <Button
          type="button"
          variant="outline"
          className="rounded-full"
          onClick={() => {
            const selected = records.filter(
              (record) =>
                (record.sheet === "ledger" || record.sheet === "target") &&
                (viewMode === "month" || record.entryDate === viewDate) &&
                record.details.some((cell) => cell.trim() !== ""),
            );
            if (selected.length === 0) {
              toast.error(
                viewMode === "day"
                  ? "No expense records for this day to share."
                  : "No expense records for this month to share.",
              );
              return;
            }
            const from = viewMode === "day" ? viewDate : `${month}-01`;
            const to = viewMode === "day" ? viewDate : lastDay(month);
            const filename = `expenses-${from}-to-${to}`;
            const startingBalance = expenseOpeningBalanceBefore(
              records,
              from,
              query.data?.previousClosingBalance ?? null,
            );
            const sheets = expenseExportSheets(selected, from, to, startingBalance);
            downloadExcel(filename, sheets);
            window.open(
              "https://chat.whatsapp.com/DcfiWl1yjj4KrppdFglUH0",
              "_blank",
              "noopener,noreferrer",
            );
            toast.info("Excel downloaded. Attach it in the WhatsApp group and send it.");
          }}
        >
          WhatsApp
        </Button>
        <ExportExcelButton
          filename={`expenses-${exportFrom}-to-${exportTo}`}
          load={async () => {
            if (!exportFrom || !exportTo || exportFrom > exportTo)
              throw new Error("Choose a valid export date range.");
            const { records: selected, previousClosingBalance } = await apiFetch<{
              records: ExpenseRecord[];
              previousClosingBalance: number | null;
            }>(
              `/api/expenses?from=${encodeURIComponent(exportFrom)}&to=${encodeURIComponent(exportTo)}`,
            );
            return expenseExportSheets(selected, exportFrom, exportTo, previousClosingBalance);
          }}
        />
      </div>
      {query.isLoading ? <p>Loading expenses…</p> : null}
      {query.error instanceof Error ? (
        <p className="text-destructive">{query.error.message}</p>
      ) : null}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto max-w-full justify-start overflow-x-auto">
          <TabsTrigger value="expenses">Expense list</TabsTrigger>
          <TabsTrigger value="ledger">Expenses and income</TabsTrigger>
          <TabsTrigger value="target">Target wise payment</TabsTrigger>
        </TabsList>
        <TabsContent value="expenses" className="mt-4">
          <ExpenseList
            records={rows("ledger")}
            ready={query.isSuccess}
            onEdit={setEditor}
            periodControls={
              <>
                <Input
                  type="date"
                  aria-label="Expense day"
                  className="w-36"
                  value={viewMode === "day" ? viewDate : ""}
                  onChange={(event) =>
                    event.target.value ? showDay(event.target.value) : showMonth()
                  }
                />
                <MonthYearSelect
                  label="Expense"
                  value={month}
                  currentYear={Number(shopToday().slice(0, 4))}
                  onChange={showMonth}
                />
                {viewMode === "day" ? (
                  <Button variant="ghost" size="sm" onClick={() => showMonth()}>
                    All month
                  </Button>
                ) : null}
              </>
            }
          />
        </TabsContent>
        <TabsContent value="ledger" className="mt-5">
          <ExpenseTable
            key={`ledger-${viewDate}-${viewMode}`}
            sheet="ledger"
            month={month}
            viewMode={viewMode}
            entryDate={viewDate}
            emptyLabel={viewMode === "day" ? "No rows for this day." : "No rows for this month."}
            records={records.filter((record) => record.sheet === "ledger")}
            startingBalance={query.data?.previousClosingBalance ?? null}
          />
        </TabsContent>
        <TabsContent value="target" className="mt-5">
          <ExpenseTable
            key={`target-${viewDate}-${viewMode}`}
            sheet="target"
            month={month}
            viewMode={viewMode}
            entryDate={viewDate}
            emptyLabel={viewMode === "day" ? "No rows for this day." : "No rows for this month."}
            records={rows("target")}
            startingBalance={null}
          />
        </TabsContent>
      </Tabs>
      {editor ? (
        <QuickExpenseDialog
          key={editor === "new" ? editor : editor.id}
          expense={editor === "new" ? null : editor}
          defaultDate={
            viewMode === "day" || month !== shopToday().slice(0, 7) ? viewDate : shopToday()
          }
          onClose={() => setEditor(null)}
          onSaved={(date) => {
            setEditor(null);
            if (viewMode === "day") showDay(date);
            else showMonth(date.slice(0, 7));
          }}
        />
      ) : null}
    </main>
  );
}

function ExpenseList({
  records,
  ready,
  onEdit,
  periodControls,
}: {
  records: ExpenseRecord[];
  ready: boolean;
  onEdit: (record: ExpenseRecord) => void;
  periodControls: ReactNode;
}) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: (id: string) =>
      apiFetch(`/api/expenses/${encodeURIComponent(id)}/expense-only`, { method: "DELETE" }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["expenses"] });
      void queryClient.invalidateQueries({ queryKey: ["reports"] });
      void queryClient.invalidateQueries({ queryKey: ["store-overview", "expenses"] });
      toast.success("Expense removed.");
    },
    onError: (error) => toast.error(error.message),
  });
  const [search, setSearch] = useState("");
  const [method, setMethod] = useState("all");
  const [category, setCategory] = useState("");
  const categories = [
    ...new Set(records.map((row) => row.category).filter((name): name is string => Boolean(name))),
  ].sort();
  const filterCategory = categories.includes(category) ? category : "";
  const entries = records
    .flatMap((record) => {
      const entry = expenseListEntry(record);
      if (
        !entry ||
        !`${entry.description} ${entry.record.payee ?? ""}`
          .toLowerCase()
          .includes(search.trim().toLowerCase()) ||
        (filterCategory && entry.record.category !== filterCategory)
      )
        return [];
      const payments = entry.payments.filter(
        (payment) => method === "all" || payment.method === method,
      );
      if (!payments.length) return [];
      const displayedPaise = payments.reduce(
        (sum, payment) => sum + Math.round(payment.amount * 100),
        0,
      );
      return [{ ...entry, payments, displayedPaise }];
    })
    .sort((a, b) => b.record.entryDate.localeCompare(a.record.entryDate));
  const total = entries.reduce((sum, row) => sum + row.displayedPaise, 0) / 100;
  return (
    <section className="min-w-0 rounded-xl border bg-card" aria-label="Expense list">
      <div className="flex flex-wrap items-center gap-3 p-4">
        <div className="relative min-w-40 flex-1">
          <Search
            aria-hidden
            className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground"
          />
          <Input
            aria-label="Search expenses"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search description or paid to"
            className="pl-9"
          />
        </div>
        {periodControls}
        <select
          aria-label="Filter expense categories"
          value={filterCategory}
          onChange={(event) => setCategory(event.target.value)}
          className="h-9 rounded-md border bg-background px-3 text-sm"
        >
          <option value="">All categories</option>
          {categories.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <label className="space-y-1 text-sm">
          Payment method
          <select
            aria-label="Filter expense payments"
            value={method}
            onChange={(event) => setMethod(event.target.value)}
            className="block h-9 rounded-md border bg-background px-3"
          >
            <option value="all">All payments</option>
            {Object.entries(EXPENSE_PAYMENT_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {ready ? (
          <div className="flex items-center gap-3 pb-1 text-sm">
            <span className="rounded-full bg-primary/10 px-3 py-1 font-medium text-primary">
              Total {formatRupees(total)}
            </span>
            <span className="text-muted-foreground">
              {entries.length} {entries.length === 1 ? "entry" : "entries"}
            </span>
          </div>
        ) : null}
      </div>
      {ready && entries.length === 0 ? (
        <p className="px-4 pb-4 text-sm text-muted-foreground">
          No expense entries match these filters.
        </p>
      ) : null}
      {entries.length > 0 ? (
        <Table>
          <TableHeader className="bg-muted/40">
            <TableRow>
              <TableHead>Date</TableHead>
              <TableHead>Category</TableHead>
              <TableHead>Description</TableHead>
              <TableHead>Paid by</TableHead>
              <TableHead>Amount</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map(({ record, description, payments, displayedPaise }) => (
              <TableRow key={record.id}>
                <TableCell className="whitespace-nowrap">
                  {record.entryDate.split("-").reverse().join("-")}
                </TableCell>
                <TableCell>
                  {record.category ? (
                    <span className="rounded-full bg-primary/10 px-2 py-1 text-xs">
                      {record.category}
                    </span>
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell className="min-w-32">
                  <p className="font-medium">{description}</p>
                  {record.payee ? (
                    <p className="text-xs text-muted-foreground">Paid to {record.payee}</p>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-nowrap text-sm">
                  <div className="flex flex-col items-start gap-1">
                    {payments.map(({ method }) => (
                      <span key={method} className="rounded-full bg-primary/10 px-2 py-1">
                        {EXPENSE_PAYMENT_LABELS[method]}
                      </span>
                    ))}
                  </div>
                </TableCell>
                <TableCell className="whitespace-nowrap font-semibold tabular-nums">
                  {formatRupees(displayedPaise / 100)}
                </TableCell>
                <TableCell className="text-right">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={`Edit expense ${description}`}
                    onClick={() => onEdit(record)}
                  >
                    <Pencil aria-hidden />
                  </Button>
                  {!record.details.slice(3).some((value) => value.trim()) ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      disabled={remove.isPending}
                      aria-label={`Remove expense ${description}`}
                      onClick={() => {
                        if (window.confirm(`Remove expense ${description}?`))
                          remove.mutate(record.id);
                      }}
                    >
                      <Trash2 aria-hidden />
                    </Button>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      ) : null}
    </section>
  );
}

function QuickExpenseDialog({
  expense,
  defaultDate,
  onClose,
  onSaved,
}: {
  expense: ExpenseRecord | null;
  defaultDate: string;
  onClose: () => void;
  onSaved: (date: string) => void;
}) {
  const cache = useQueryClient();
  const [date, setDate] = useState(expense?.entryDate ?? defaultDate);
  const [description, setDescription] = useState(expense?.details[0] ?? "");
  const [category, setCategory] = useState(expense?.category ?? "");
  const [payee, setPayee] = useState(expense?.payee ?? "");
  const [cash, setCash] = useState(expense?.details[2] ?? "");
  const [gpayCheque, setGpayCheque] = useState(expense?.details[1] ?? "");
  const [noncashMethod, setNoncashMethod] = useState<ExpenseNoncashMethod | "">(
    expense?.noncashMethod ?? "",
  );
  const legacyNoncash = Boolean(expense?.details[1]?.trim() && !expense.noncashMethod);
  const hasOtherLedgerValues = expense?.details.slice(3).some((value) => value.trim()) ?? false;
  const isValidMoney = (text: string, previous: string) =>
    !text.trim() ||
    text === previous ||
    (/^\d+(?:\.\d{1,2})?$/.test(text.trim()) && Number(text) > 0);
  const valid = Boolean(
    description.trim() &&
    date &&
    (cash.trim() || gpayCheque.trim()) &&
    (!gpayCheque.trim() || noncashMethod || legacyNoncash) &&
    isValidMoney(cash, expense?.details[2] ?? "") &&
    isValidMoney(gpayCheque, expense?.details[1] ?? ""),
  );
  const save = useMutation({
    mutationFn: () => {
      const details = Array.from(
        { length: LEDGER_COLUMNS.length },
        (_, index) => expense?.details[index] ?? "",
      );
      details[0] = description.trim();
      details[1] = gpayCheque.trim();
      details[2] = cash.trim();
      return apiFetch(expense ? `/api/expenses/${expense.id}` : "/api/expenses", {
        method: expense ? "PATCH" : "POST",
        body: JSON.stringify({
          sheet: "ledger",
          entryDate: date,
          details,
          ...(category.trim() || expense?.category ? { category: category.trim() || null } : {}),
          ...(payee.trim() || expense?.payee ? { payee: payee.trim() || null } : {}),
          ...(gpayCheque.trim() && noncashMethod
            ? { noncashMethod }
            : expense?.noncashMethod
              ? { noncashMethod: null }
              : {}),
        }),
      });
    },
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["expenses"] });
      void cache.invalidateQueries({ queryKey: ["store-overview", "expenses"] });
      void cache.invalidateQueries({ queryKey: ["reports"] });
      onSaved(date);
    },
  });
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !save.isPending) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{expense ? "Edit expense" : "Add expense"}</DialogTitle>
          <DialogDescription>
            Enter Cash, a non-cash amount, or both for a split payment.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid && !save.isPending) save.mutate();
          }}
        >
          <fieldset disabled={save.isPending} className="space-y-3">
            <label className="block space-y-1 text-sm">
              Expense date
              <Input
                type="date"
                readOnly={hasOtherLedgerValues}
                value={date}
                required
                onChange={(event) => setDate(event.target.value)}
              />
            </label>
            {hasOtherLedgerValues ? (
              <p className="text-xs text-muted-foreground">
                This row also contains ledger entries. Change its date in Expenses and income.
              </p>
            ) : null}
            <label className="block space-y-1 text-sm">
              Description
              <Input
                value={description}
                maxLength={300}
                required
                onChange={(event) => setDescription(event.target.value)}
              />
            </label>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                Category
                <Input
                  value={category}
                  maxLength={80}
                  onChange={(event) => setCategory(event.target.value)}
                />
              </label>
              <label className="space-y-1 text-sm">
                Paid to
                <Input
                  value={payee}
                  maxLength={120}
                  onChange={(event) => setPayee(event.target.value)}
                />
              </label>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <label className="space-y-1 text-sm">
                Cash
                <Input
                  value={cash}
                  inputMode="decimal"
                  onChange={(event) => setCash(event.target.value)}
                />
              </label>
              <label className="space-y-1 text-sm">
                Non-cash amount
                <Input
                  value={gpayCheque}
                  inputMode="decimal"
                  onChange={(event) => setGpayCheque(event.target.value)}
                />
              </label>
            </div>
            {gpayCheque.trim() && (
              <label className="block space-y-1 text-sm">
                <span id="expense-noncash-method-label">Non-cash payment method</span>
                <select
                  aria-labelledby="expense-noncash-method-label"
                  value={noncashMethod}
                  onChange={(event) =>
                    setNoncashMethod(event.target.value as ExpenseNoncashMethod | "")
                  }
                  className="block h-9 w-full rounded-md border bg-background px-3"
                  required={!legacyNoncash}
                >
                  <option value="">
                    {legacyNoncash ? EXPENSE_PAYMENT_LABELS.unspecified : "Choose a payment method"}
                  </option>
                  {EXPENSE_NONCASH_METHODS.map((method) => (
                    <option key={method} value={method}>
                      {EXPENSE_PAYMENT_LABELS[method]}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {save.error ? (
              <p role="alert" className="text-sm text-destructive">
                {save.error.message}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button type="submit" disabled={!valid}>
                {save.isPending ? "Saving…" : "Save expense"}
              </Button>
            </div>
          </fieldset>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function lastDay(month: string): string {
  const [year = "1970", number = "1"] = month.split("-");
  return new Date(Date.UTC(Number(year), Number(number), 0)).toISOString().slice(0, 10);
}
function shiftDay(date: string, days: number): string {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

const amountFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const currencyFormat = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

function ExpenseTable({
  sheet,
  month,
  viewMode,
  entryDate,
  emptyLabel,
  records,
  startingBalance,
}: {
  sheet: "ledger" | "target";
  month: string;
  viewMode: "day" | "month";
  entryDate: string;
  emptyLabel: string;
  records: ExpenseRecord[];
  startingBalance: number | null;
}) {
  const client = useQueryClient();
  const columns = expenseColumns(sheet);
  const [editing, setEditing] = useState<string | null>(null);
  const [date, setDate] = useState(entryDate);
  const dateInput = useRef<HTMLInputElement>(null);
  const inputColumns = sheet === "target" ? columns.slice(2) : columns;
  const [cells, setCells] = useState<string[]>(Array(inputColumns.length).fill(""));
  const openingRows = sheet === "ledger" ? expenseOpeningBalanceRows(records, startingBalance) : [];
  if (
    sheet === "ledger" &&
    viewMode === "day" &&
    !records.some((record) => record.entryDate === entryDate) &&
    expenseOpeningBalanceBefore(records, entryDate, startingBalance) !== null
  ) {
    const cells = Array(columns.length).fill("") as string[];
    cells[3] = "OPENING BALANCES";
    cells[6] = String(expenseOpeningBalanceBefore(records, entryDate, startingBalance));
    openingRows.push({
      id: `opening-${entryDate}`,
      sheet: "ledger",
      entryDate,
      details: cells,
    });
  }
  const displayRecords = [...records, ...openingRows]
    .filter((record) => viewMode === "month" || record.entryDate === entryDate)
    .sort((a, b) => {
      const dayOrder = a.entryDate.localeCompare(b.entryDate);
      if (dayOrder) return dayOrder;
      return Number(b.id.startsWith("opening-")) - Number(a.id.startsWith("opening-"));
    });
  const dailyGroups = new Map<string, ExpenseRecord[]>();
  if (sheet === "ledger") {
    for (const record of displayRecords) {
      const group = dailyGroups.get(record.entryDate) ?? [];
      group.push(record);
      dailyGroups.set(record.entryDate, group);
    }
  }
  const save = useMutation({
    mutationFn: () =>
      apiFetch(`/api/expenses${editing ? `/${editing}` : ""}`, {
        method: editing ? "PATCH" : "POST",
        body: JSON.stringify({ sheet, entryDate: date, details: savedExpenseCells(sheet, cells) }),
      }),
    onSuccess: async () => {
      setEditing(null);
      setCells(Array(inputColumns.length).fill(""));
      toast.success("Row saved.");
      await client.invalidateQueries({ queryKey: ["expenses", month] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/expenses/${id}`, { method: "DELETE" }),
    onSuccess: async () => {
      toast.success("Row removed.");
      await client.invalidateQueries({ queryKey: ["expenses", month] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const saveOpening = useMutation({
    mutationFn: (row: ExpenseRecord) =>
      apiFetch("/api/expenses", {
        method: "POST",
        body: JSON.stringify({ sheet: "ledger", entryDate: row.entryDate, details: row.details }),
      }),
    onSuccess: async () => {
      toast.success("Opening balance saved.");
      await client.invalidateQueries({ queryKey: ["expenses", month] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!cells.some((v) => v.trim())) {
      toast.error("Enter at least one value.");
      return;
    }
    save.mutate();
  }
  function edit(r: ExpenseRecord) {
    setEditing(r.id);
    setDate(r.entryDate);
    setCells(
      inputColumns.map((_, index) =>
        sheet === "target" && index === 4
          ? targetPercentageForInput(r.details[index] ?? "")
          : (r.details[index] ?? ""),
      ),
    );
    dateInput.current?.focus();
  }
  return (
    <section className="space-y-4">
      <h2 className="text-lg font-semibold" id={`${sheet}-entry-heading`}>
        {editing ? "Edit row" : "Add row"}
      </h2>
      <form
        onSubmit={submit}
        aria-labelledby={`${sheet}-entry-heading`}
        className="min-w-0 overflow-x-auto rounded-2xl border border-border bg-card dark:border-[#806773]"
      >
        {sheet === "ledger" ? (
          <label className="block w-48 p-3 text-sm">
            Entry date
            <Input
              ref={dateInput}
              aria-label="Entry date"
              type="date"
              required
              value={date}
              onChange={(event) => setDate(event.target.value)}
              className="mt-1 w-full"
            />
          </label>
        ) : null}
        <table className="w-full min-w-max text-sm">
          <thead className="bg-muted/50">
            <tr>
              <ExpenseColumnHeaders sheet={sheet} columns={columns} />
              <th className="p-3 text-left">Actions</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-t bg-muted/20">
              {sheet === "target" ? <td className="p-2" /> : null}
              {sheet === "target" ? (
                <td className="p-2">
                  <Input
                    ref={dateInput}
                    aria-label="Entry date"
                    type="date"
                    required
                    value={date}
                    onChange={(event) => setDate(event.target.value)}
                    className="min-w-36"
                  />
                </td>
              ) : null}
              {inputColumns.map((label, index) => (
                <td key={`${label}-${index}`} className="p-2">
                  <Input
                    aria-label={
                      sheet === "ledger" && label === "CASH"
                        ? index === 2
                          ? "Cash expenses"
                          : "Cash receipts"
                        : label
                    }
                    className="min-w-24"
                    placeholder={sheet === "target" && index === 4 ? "e.g. 1" : undefined}
                    value={cells[index] ?? ""}
                    onChange={(e) =>
                      setCells((previous) =>
                        previous.map((value, cell) => (cell === index ? e.target.value : value)),
                      )
                    }
                  />
                </td>
              ))}
              <td className="whitespace-nowrap p-2">
                <div className="flex gap-2">
                  <Button type="submit" disabled={save.isPending}>
                    {save.isPending ? "Saving…" : editing ? "Save changes" : "Add row"}
                  </Button>
                  {editing ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setEditing(null);
                        setCells(Array(inputColumns.length).fill(""));
                      }}
                    >
                      Cancel
                    </Button>
                  ) : null}
                </div>
              </td>
            </tr>
            {sheet === "ledger"
              ? [...dailyGroups.entries()].map(([day, dayRecords]) => (
                  <Fragment key={day}>
                    <tr className="border-t border-border bg-muted/30 font-semibold dark:border-[#806773]">
                      <td colSpan={3} className="border-x border-border dark:border-[#806773]" />
                      <td className="border-x border-border p-3 text-center dark:border-[#806773]">
                        {excelDate(day)}
                      </td>
                      <td
                        colSpan={columns.length - 4}
                        className="border-x border-border dark:border-[#806773]"
                      />
                      <td className="border-x border-border dark:border-[#806773]" />
                    </tr>
                    <tr className="bg-muted/50">
                      <ExpenseColumnHeaders sheet="ledger" columns={columns} />
                      <th className="p-3 text-left">Actions</th>
                    </tr>
                    {dayRecords.map((r) => {
                      const generated = r.id.startsWith("opening-");
                      return (
                        <tr
                          key={r.id}
                          className={
                            generated
                              ? "border-t border-border bg-muted/20 dark:border-[#806773]"
                              : "border-t border-border dark:border-[#806773]"
                          }
                        >
                          {columns.map((_, index) => (
                            <td
                              key={index}
                              className="border-x border-border p-3 text-center dark:border-[#806773]"
                            >
                              <span className={expenseCellColor(index, r.details[index] ?? "")}>
                                {r.details[index] || "—"}
                              </span>
                            </td>
                          ))}
                          <td className="whitespace-nowrap p-3">
                            {generated ? (
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                onClick={() => saveOpening.mutate(r)}
                                disabled={saveOpening.isPending}
                              >
                                Save opening balance
                              </Button>
                            ) : (
                              <>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => edit(r)}
                                >
                                  Edit
                                </Button>{" "}
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  onClick={() => remove.mutate(r.id)}
                                  disabled={remove.isPending}
                                >
                                  Remove
                                </Button>
                              </>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                    <LedgerFooterRows totals={expenseLedgerTotals(dayRecords)} />
                  </Fragment>
                ))
              : records.map((r, index) => (
                  <tr key={r.id} className="border-t">
                    <td className="border-x border-border p-3 text-center dark:border-[#806773]">
                      {String(index + 1)}
                    </td>
                    <td className="border-x border-border p-3 text-center dark:border-[#806773]">
                      {r.entryDate}
                    </td>
                    {r.details.map((value, i) => (
                      <td
                        key={i}
                        className="border-x border-border p-3 text-center dark:border-[#806773]"
                      >
                        {formatExpenseValue(sheet, i, value) || "—"}
                      </td>
                    ))}
                    <td className="whitespace-nowrap p-3">
                      <Button type="button" size="sm" variant="outline" onClick={() => edit(r)}>
                        Edit
                      </Button>{" "}
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => remove.mutate(r.id)}
                        disabled={remove.isPending}
                      >
                        Remove
                      </Button>
                    </td>
                  </tr>
                ))}
          </tbody>
        </table>
        {!displayRecords.length ? (
          <p className="border-t p-6 text-sm text-muted-foreground">{emptyLabel}</p>
        ) : null}
      </form>
    </section>
  );
}

function LedgerFooterRow({ cells }: { cells: (string | number)[] }) {
  return (
    <tr className="border-y border-[#8a6500] bg-[#FFC000] font-medium text-black">
      {cells.map((value, index) => (
        <td
          key={index}
          className="whitespace-nowrap border border-[#8a6500] p-3 text-center tabular-nums"
        >
          {typeof value === "number" ? amountFormat.format(value) : value}
        </td>
      ))}
      <td className="border border-[#8a6500] p-3" />
    </tr>
  );
}

function LedgerFooterRows({ totals }: { totals: ReturnType<typeof expenseLedgerTotals> }) {
  return (
    <>
      <LedgerFooterRow
        cells={[
          "TOT EXPENSES",
          totals.gpayCheque,
          totals.cashExpenses,
          "",
          "",
          "CASH RECIPETS",
          totals.cashReceipts,
          "",
          totals.savingsAccount,
          totals.currentAccount,
          totals.billPending,
          "",
          totals.vishalCurrentAccount,
        ]}
      />
      <LedgerFooterRow
        cells={[
          "SREEDEVI MAM",
          "",
          "",
          "",
          "",
          "CASH EXPENSES",
          totals.cashExpenses,
          "",
          "",
          "",
          "",
          "",
          "",
        ]}
      />
      <LedgerFooterRow
        cells={["", "", "", "", "", "HAND CASH", totals.handCash, "", "", "", "", "", ""]}
      />
    </>
  );
}

function ExpenseColumnHeaders({
  sheet,
  columns,
}: {
  sheet: "ledger" | "target";
  columns: readonly string[];
}) {
  return (
    <>
      {columns.map((column, index) => {
        const color =
          sheet === "ledger"
            ? index < 2 || column === "PAYMENT STATUS"
              ? "text-[#FF0000]"
              : index === 2
                ? "text-foreground"
                : "text-[#00B050]"
            : "text-foreground";
        return (
          <th
            key={`${column}-${index}`}
            className={`border border-border p-3 text-center font-semibold dark:border-[#806773] ${color}`}
          >
            {column}
          </th>
        );
      })}
    </>
  );
}

function expenseCellColor(index: number, value: string): string {
  const text = value.trim().toUpperCase();
  if (index === 10 && ["NILL", "BILL PENDING"].includes(text)) return "text-[#00B050]";
  if (index !== 11) return "";
  if (["PAID", "CLEARED", "ADVANCE", "ADVANCE (2)"].includes(text)) return "text-[#00B050]";
  if (text.includes("NOT PAID") || text.includes("NOT CLEARED")) return "text-[#FF0000]";
  return "";
}

function excelDate(date: string): string {
  const [year = "", month = "", day = ""] = date.split("-");
  return `${month}-${day}-${year.slice(-2)}`;
}

function targetPercentageForInput(value: string): string {
  const parsed = Number(value.replace("%", "").trim());
  return value.trim() && Number.isFinite(parsed) ? String(parsed * 100) : value;
}

function savedExpenseCells(sheet: "ledger" | "target", cells: string[]): string[] {
  if (sheet !== "target") return cells;
  return cells.map((value, index) => {
    if (index !== 4 || !value.trim()) return value;
    const parsed = Number(value.replace("%", "").trim());
    return Number.isFinite(parsed) ? String(parsed / 100) : value;
  });
}

function formatExpenseValue(sheet: "ledger" | "target", index: number, value: string): string {
  if (sheet !== "target") return value;
  if (index === 4) {
    const parsed = Number(value.replace("%", "").trim());
    return Number.isFinite(parsed)
      ? `${new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 }).format(parsed * 100)}%`
      : value;
  }
  if (index === 3 || index === 5) {
    const parsed = Number(value.replace(/[₹,\s]/g, ""));
    return Number.isFinite(parsed) ? currencyFormat.format(parsed) : value;
  }
  return value;
}
