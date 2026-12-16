import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { createFileRoute, Link, Outlet, useMatch } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import type { Database } from "@/integrations/supabase/types";
import { apiFetch } from "@/lib/api";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { PrintTableButton } from "@/components/app/PrintTableButton";
import { MonthYearSelect } from "@/components/app/MonthYearSelect";
import { ListFooter } from "@/components/app/ListFooter";
import { PAGE_SIZE } from "@/lib/paging";
import { EXPENSE_PAYMENT_LABELS, expenseListEntry, type ExpenseRecord } from "@/lib/expenses";
import type { StitchingOrder } from "@/lib/stitching";
import { monthStart, profitAfterRefunds, rangeProblem } from "@/lib/reports";
import { billStatusLabel, paymentModeLabel, shopToday } from "@/lib/sales";
import { formatRupees } from "@/lib/products";
import type { ReportAnalytics } from "@/lib/report-analytics";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableFooter,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export const Route = createFileRoute("/_authenticated/admin/reports")({
  head: () => ({
    meta: [
      { title: "Reports — Ladies Collections" },
      {
        name: "description",
        content:
          "Invoice, collection, pending, mismatch, and return reports for Ladies Collections.",
      },
    ],
  }),
  component: ReportsRoute,
});

const REPORTS = [
  {
    id: "invoices",
    label: "Sales (bills)",
    description: "Customer, discounts, and invoice totals",
  },
  {
    id: "itemSales",
    label: "Item-wise sales",
    description: "Sold, returned and net sold by product and unit",
  },
  {
    id: "stitching",
    label: "Tailoring orders",
    description: "Orders placed, due dates, status, and charges",
  },
  {
    id: "expenses",
    label: "Expenses",
    description: "Recorded expenses by category and payment method",
  },
  {
    id: "itemReturns",
    label: "Returned items",
    description: "Returned quantities and their original invoices",
  },
  {
    id: "returnEntries",
    label: "Recorded sales returns",
    description: "Entries marked Sales return on bills",
  },
  {
    id: "salesExpenses",
    label: "Sales less expenses",
    description: "Net sales, return credits and expenses by day or month",
  },
  { id: "returns", label: "Cancelled invoices" },
  { id: "items", label: "Bill items" },
  { id: "extract", label: "Invoice list (extract)" },
  { id: "collections", label: "Collection list (date)" },
  { id: "showrooms", label: "Collection list (showroom)" },
  { id: "pending", label: "Payment pending" },
  { id: "mismatch", label: "Inventory mismatch" },
] as const;

type ReportId = (typeof REPORTS)[number]["id"];

const AnalyticsVisualizations = lazy(() =>
  import("@/components/reports/AnalyticsVisualizations").then((module) => ({
    default: module.AnalyticsVisualizations,
  })),
);

const REPORT_NOTES: Record<ReportId, string> = {
  expenses:
    "Cash and non-cash expenses. Older entries without a confirmed payment method are shown as unspecified.",
  stitching:
    "Orders placed in the selected period. Find imported measurements under Customer tailoring records.",
  invoices:
    "One row per bill in the dates, excluding drafts and cancelled bills. Gross, discount and net are on the bill. For legacy comparisons, use these bill-level discounts: the old site's date report was observed to show ₹0 discounts and gross as net; verify older totals against the bill details or this report.",
  itemSales:
    "Choose a bill date range. Sold adds tracked returns back to the remaining billed quantity. Returned includes tracked returns against those bills, even if they came back later. Use Returned items to filter by return date.",
  salesExpenses:
    "Return credits use the entry date. Profit is net billed sales less return credits and expenses. Item returns already reduce billed sales.",
  items: "One row per line on those bills. This is the same list as Extract, without the customer.",
  extract: "The same lines as Items, with the customer name added.",
  collections: "Payments taken on the chosen date, one row per payment.",
  showrooms:
    "Each payment in the dates, with its date, bill, customer and method. Showroom is the note on that payment.",
  pending:
    "Bills in the chosen book that still have a balance. The total is the whole book, not only this page.",
  mismatch:
    "Inventory numbers whose shelf quantity does not equal what was received minus what was billed. Matching numbers stay on the stock list.",
  itemReturns:
    "Shows merchandise returned from posted invoices, including exchanges, by return date. Line value removed shows the reduction on the original invoice line. For separate return credits, use Recorded sales returns. Coverage starts when item return tracking was enabled.",
  returns: "Cancelled bills in the dates, one row per bill.",
  returnEntries:
    "These credits reduce the amount due. They do not record a cash refund. See Returned items for goods taken back.",
};

function ReportsRoute() {
  const analytics = useMatch({
    from: "/_authenticated/admin/reports/advanced-analytics",
    shouldThrow: false,
  });
  return analytics ? <Outlet /> : <ReportsPage />;
}

function ReportsPage() {
  const today = shopToday();
  const [periodMode, setPeriodMode] = useState<"month" | "year" | "range">("month");
  const [month, setMonth] = useState(today.slice(0, 7));
  const [year, setYear] = useState(Number(today.slice(0, 4)));
  const [periodError, setPeriodError] = useState<string | null>(null);
  const [report, setReport] = useState<ReportId>("invoices");
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [from, setFrom] = useState(monthStart(today));
  const [to, setTo] = useState(today);
  const [date, setDate] = useState(today);
  const [books, setBooks] = useState<"new" | "old">("new");
  const [page, setPage] = useState(1);
  const [salesExpenseGroup, setSalesExpenseGroup] = useState<"day" | "month">("day");
  const [applied, setApplied] = useState({
    from: monthStart(today),
    to: today,
    date: today,
    books: "new" as "new" | "old",
  });
  function applyRange(start: string, end = today) {
    setPeriodError(null);
    setFrom(start);
    setTo(end);
    setApplied((current) => ({ ...current, from: start, to: end }));
    setPage(1);
  }
  function chooseMonth(value: string) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return;
    setMonth(value);
    setPeriodMode("month");
    const end = dateOffset(`${value}-28`, 4).slice(0, 7);
    applyRange(`${value}-01`, value === today.slice(0, 7) ? today : dateOffset(`${end}-01`, -1));
  }
  function chooseYear(value: number) {
    setYear(value);
    setPeriodMode("year");
    applyRange(`${value}-01-01`, value === Number(today.slice(0, 4)) ? today : `${value}-12-31`);
  }
  const lastWeek = dateOffset(today, -6);
  const yesterday = dateOffset(today, -1);
  const lastMonth = previousMonth(today);
  const needsRange = report !== "collections" && report !== "pending" && report !== "mismatch";
  const needsDate = report === "collections";

  const result = useQuery({
    queryKey: ["reports", report, applied, page, salesExpenseGroup],
    queryFn: () => loadReport(report, applied, page, false, salesExpenseGroup),
  });
  const analytics = useQuery({
    queryKey: ["report-analytics", applied.from, applied.to],
    enabled: showAnalytics,
    queryFn: () =>
      apiFetch<ReportAnalytics>(
        `/api/reports/analytics?from=${encodeURIComponent(applied.from)}&to=${encodeURIComponent(applied.to)}`,
      ),
  });

  const reportLabel = REPORTS.find(({ id }) => id === report)?.label ?? "Report";
  const periodLines = needsDate
    ? [`Date: ${legacyReportDate(applied.date)}`]
    : needsRange
      ? [`From: ${legacyReportDate(applied.from)}`, `To: ${legacyReportDate(applied.to)}`]
      : [];
  const paged =
    report === "pending" ||
    report === "stitching" ||
    report === "itemSales" ||
    report === "itemReturns";
  async function exportSheet() {
    const sheet = paged ? await loadReport(report, applied, 1, true) : result.data;
    if (!sheet) throw new Error("Load the report before exporting.");
    return {
      columns: sheet.columns,
      rows: [...sheet.rows, ...sheetFooters(sheet)],
    };
  }

  function reportButton(item: (typeof REPORTS)[number]) {
    return (
      <Button
        key={item.id}
        type="button"
        className={`h-auto min-h-14 flex-col items-start justify-center gap-1 whitespace-normal rounded-xl px-4 py-3 text-left ${report === item.id ? "border border-primary bg-primary/10" : "bg-card"}`}
        aria-pressed={report === item.id}
        variant={report === item.id ? "secondary" : "outline"}
        onClick={() => {
          setReport(item.id);
          setPage(1);
          setPeriodError(null);
        }}
      >
        <span className="font-semibold">{item.label}</span>
        {"description" in item ? (
          <span className="text-xs font-normal text-muted-foreground">{item.description}</span>
        ) : null}
      </Button>
    );
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-6 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-semibold">Reports</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Choose a report and period, then preview, print, or export.
          </p>
        </div>
        <Button asChild variant="outline">
          <Link to="/admin/reports/advanced-analytics">Advanced Analytics</Link>
        </Button>
      </header>
      <nav aria-label="Common reports" className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {REPORTS.filter((item) => "description" in item).map(reportButton)}
      </nav>
      <details
        className="rounded-xl border bg-card px-4 py-2"
        open={!REPORTS.some((item) => item.id === report && "description" in item) || undefined}
      >
        <summary className="cursor-pointer text-sm font-medium">More reports</summary>
        <nav aria-label="Operational reports" className="mt-3 flex flex-wrap gap-2">
          {REPORTS.filter((item) => !("description" in item)).map(reportButton)}
        </nav>
      </details>
      <section aria-label="Report filters" className="min-w-0 rounded-xl border bg-card p-4">
        <div className="flex flex-wrap items-end justify-between gap-3">
          {needsRange || needsDate ? (
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                const problem = needsRange ? rangeProblem(from, to) : rangeProblem(date, date);
                setPeriodError(problem);
                if (!problem) {
                  setApplied({ from, to, date, books });
                  setPage(1);
                }
              }}
            >
              {needsDate ? (
                <div className="space-y-2">
                  <Label htmlFor="report-date">Date</Label>
                  <Input
                    id="report-date"
                    type="date"
                    value={date}
                    onChange={(event) => setDate(event.target.value)}
                    required
                  />
                </div>
              ) : (
                <>
                  <div className="space-y-1">
                    <p className="text-sm font-medium">Period</p>
                    <div className="flex flex-wrap gap-1 rounded-lg bg-muted p-1">
                      {(
                        [
                          ["range", "Date range"],
                          ["month", "Month"],
                          ["year", "Year"],
                        ] as const
                      ).map(([mode, label]) => (
                        <Button
                          key={mode}
                          size="sm"
                          type="button"
                          aria-pressed={periodMode === mode}
                          variant={periodMode === mode ? "secondary" : "ghost"}
                          onClick={() => {
                            if (mode === "month") chooseMonth(month);
                            else if (mode === "year") chooseYear(year);
                            else setPeriodMode("range");
                          }}
                        >
                          {label}
                        </Button>
                      ))}
                    </div>
                  </div>
                  {periodMode === "month" ? (
                    <MonthYearSelect
                      label="Report"
                      value={month}
                      currentYear={Number(today.slice(0, 4))}
                      onChange={chooseMonth}
                    />
                  ) : periodMode === "year" ? (
                    <div className="space-y-1">
                      <Label htmlFor="report-year">Report year</Label>
                      <select
                        id="report-year"
                        className="block h-9 rounded-md border bg-background px-2"
                        value={year}
                        onChange={(event) => chooseYear(Number(event.target.value))}
                      >
                        {Array.from(
                          { length: Number(today.slice(0, 4)) - 1999 },
                          (_, index) => Number(today.slice(0, 4)) - index,
                        ).map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          type="button"
                          variant={
                            applied.from === yesterday && applied.to === yesterday
                              ? "default"
                              : "outline"
                          }
                          className="rounded-full"
                          onClick={() => {
                            setPeriodMode("range");
                            applyRange(yesterday, yesterday);
                          }}
                        >
                          Yesterday
                        </Button>
                        <Button
                          type="button"
                          variant={
                            applied.from === lastWeek && applied.to === today
                              ? "default"
                              : "outline"
                          }
                          className="rounded-full"
                          onClick={() => {
                            setPeriodMode("range");
                            applyRange(lastWeek);
                          }}
                        >
                          Last 7 days
                        </Button>
                        <Button
                          type="button"
                          variant={
                            applied.from === lastMonth.from && applied.to === lastMonth.to
                              ? "default"
                              : "outline"
                          }
                          className="rounded-full"
                          onClick={() => chooseMonth(lastMonth.from.slice(0, 7))}
                        >
                          Last month
                        </Button>
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="report-from">From date</Label>
                        <Input
                          id="report-from"
                          type="date"
                          value={from}
                          onChange={(event) => setFrom(event.target.value)}
                          required
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor="report-to">To date</Label>
                        <Input
                          id="report-to"
                          type="date"
                          value={to}
                          onChange={(event) => setTo(event.target.value)}
                          required
                        />
                      </div>
                    </>
                  )}
                </>
              )}
              {needsDate || periodMode === "range" ? <Button type="submit">Apply</Button> : null}
            </form>
          ) : null}
          {report === "pending" ? (
            <div className="flex flex-wrap items-center gap-3">
              <Select
                value={books}
                onValueChange={(value) => {
                  const next = value === "old" ? "old" : "new";
                  setBooks(next);
                  setPage(1);
                  setApplied((current) => ({ ...current, books: next }));
                }}
              >
                <SelectTrigger className="w-64" aria-label="Which books">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="new">Live book</SelectItem>
                  <SelectItem value="old">Old book — copied balances</SelectItem>
                </SelectContent>
              </Select>
            </div>
          ) : null}
          {report === "salesExpenses" ? (
            <label className="flex w-fit items-center gap-3 text-sm">
              Group by
              <Select
                value={salesExpenseGroup}
                onValueChange={(value: "day" | "month") => setSalesExpenseGroup(value)}
              >
                <SelectTrigger aria-label="Group sales and expenses by" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="day">Day</SelectItem>
                  <SelectItem value="month">Month</SelectItem>
                </SelectContent>
              </Select>
            </label>
          ) : null}
          {result.data && (result.data.rows.length > 0 || sheetFooters(result.data).length > 0) ? (
            <div className="flex flex-wrap gap-2">
              <PrintTableButton
                title={reportLabel}
                load={async () => ({ ...(await exportSheet()), lines: periodLines })}
              />
              <ExportExcelButton
                filename={[
                  report,
                  ...(needsDate ? [applied.date] : needsRange ? [applied.from, applied.to] : []),
                ].join("-")}
                load={async () => [{ name: "Report", ...(await exportSheet()) }]}
              />
            </div>
          ) : null}
        </div>
        {periodError ? (
          <p role="alert" className="text-sm text-destructive">
            {periodError}
          </p>
        ) : null}
      </section>
      <section
        aria-label="Report preview"
        className="min-w-0 space-y-3 rounded-xl border bg-card p-4 md:p-6"
      >
        <header>
          <h2 className="text-lg font-semibold">{reportLabel}</h2>
          <p className="text-sm text-muted-foreground">{REPORT_NOTES[report]}</p>
          {result.data ? (
            <p className="mt-1 text-sm text-muted-foreground">
              {[
                ...periodLines,
                `${(result.data.total ?? result.data.rows.length).toLocaleString("en-IN")} rows`,
              ].join(" · ")}
            </p>
          ) : null}
        </header>
        {result.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {result.error instanceof Error ? (
          <p className="text-sm text-destructive">{result.error.message}</p>
        ) : null}
        {result.data?.note ? (
          <p className="text-sm text-muted-foreground">{result.data.note}</p>
        ) : null}
        {result.data ? <ReportTable sheet={result.data} /> : null}
        {paged && result.data ? (
          <ListFooter
            page={page}
            total={result.data.total ?? 0}
            shown={result.data.rows.length}
            onPage={setPage}
          />
        ) : null}
      </section>
      <Button
        type="button"
        variant="outline"
        aria-expanded={showAnalytics}
        aria-controls="report-overview"
        onClick={() => setShowAnalytics(!showAnalytics)}
      >
        {showAnalytics ? "Hide store overview" : "Show store overview"}
      </Button>
      {showAnalytics ? (
        <section
          id="report-overview"
          className="space-y-4 rounded-2xl border border-border bg-card p-4 md:p-6"
        >
          <div>
            <h2 className="text-xl font-semibold">Store overview</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Sales and collections use the selected dates. Product sales and customer lifetime
              payments cover all available history; draft and cancelled bills are excluded. Stock
              value uses current selling prices.
            </p>
          </div>
          {analytics.isLoading ? (
            <p className="text-sm text-muted-foreground">Loading analytics…</p>
          ) : analytics.error instanceof Error ? (
            <p className="text-sm text-destructive">{analytics.error.message}</p>
          ) : analytics.data ? (
            <Tabs defaultValue="overview" className="space-y-4">
              <TabsList className="h-auto flex-wrap justify-start">
                <TabsTrigger value="overview">Overview</TabsTrigger>
                <TabsTrigger value="products">Products &amp; inventory</TabsTrigger>
                <TabsTrigger value="customers">Customers</TabsTrigger>
              </TabsList>
              <TabsContent value="overview" className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
                  <AnalyticsMetric
                    label="Bills in range"
                    value={String(analytics.data.summary.bill_count)}
                  />
                  <AnalyticsMetric
                    label="Net sales in range"
                    value={formatRupees(analytics.data.summary.net_sales)}
                  />
                  <AnalyticsMetric
                    label="Collected in range"
                    value={formatRupees(analytics.data.summary.collected)}
                  />
                  <AnalyticsMetric
                    label="Paying customers · lifetime"
                    value={String(analytics.data.summary.paying_customers)}
                  />
                  <AnalyticsMetric
                    label="Styles in stock"
                    value={`${analytics.data.summary.stocked_styles} / ${analytics.data.summary.catalogue_styles}`}
                  />
                  <AnalyticsMetric
                    label="Stock value at retail price"
                    value={formatRupees(analytics.data.summary.retail_stock_value)}
                  />
                  <AnalyticsMetric
                    label="Customers in database"
                    value={String(analytics.data.summary.customer_count)}
                  />
                </div>
                <DeferredAnalyticsVisualizations data={analytics.data} view="overview" />
              </TabsContent>
              <TabsContent value="products" className="space-y-4">
                <DeferredAnalyticsVisualizations data={analytics.data} view="products" />
              </TabsContent>
              <TabsContent value="customers" className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <AnalyticsMetric
                    label="Paying customers · lifetime"
                    value={String(analytics.data.summary.paying_customers)}
                  />
                  <AnalyticsMetric
                    label="Customers in database"
                    value={String(analytics.data.summary.customer_count)}
                  />
                </div>
                <DeferredAnalyticsVisualizations data={analytics.data} view="customers" />
              </TabsContent>
            </Tabs>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

type SheetCell = string | number;
type Sheet = {
  columns: string[];
  rows: SheetCell[][];
  note?: string;
  totalRow?: SheetCell[];
  totalRows?: SheetCell[][];
  total?: number;
  invoiceIds?: string[];
};

function AnalyticsMetric({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-border bg-background/40 p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">{value}</p>
    </div>
  );
}

function DeferredAnalyticsVisualizations({
  data,
  view,
}: {
  data: ReportAnalytics;
  view: "overview" | "products" | "customers";
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [shouldLoad, setShouldLoad] = useState(false);

  useEffect(() => {
    if (shouldLoad) return;
    const container = containerRef.current;
    if (!container || typeof IntersectionObserver === "undefined") {
      setShouldLoad(true);
      return;
    }

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) {
          setShouldLoad(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(container);
    return () => observer.disconnect();
  }, [shouldLoad]);

  return (
    <div ref={containerRef}>
      {shouldLoad ? (
        <Suspense fallback={<p className="text-sm text-muted-foreground">Loading charts…</p>}>
          <AnalyticsVisualizations data={data} view={view} />
        </Suspense>
      ) : null}
    </div>
  );
}

const MONEY = new Set([
  "Net sales",
  "Recorded expenses",
  "Recorded returns",
  "Return credits",
  "Line value removed",
  "Difference",
  "Profit",
  "Cash",
  "GPay / cheque",
  "Gross",
  "Disc.",
  "Net",
  "Rate",
  "Amount",
  "Inv amount",
  "Paid",
  "Balance",
  "Gross Amount",
  "Disc. Amount",
  "Net Amount",
]);

function legacyReportDate(value: string): string {
  const [year, month, day] = value.slice(0, 10).split("-");
  return year && month && day ? `${day}-${month}-${year}` : value;
}

function showCell(column: string, value: SheetCell): string {
  if (typeof value !== "number") return value;
  return MONEY.has(column) ? formatRupees(value) : String(value);
}

function sheetFooters(sheet: Sheet): SheetCell[][] {
  return sheet.totalRows ?? (sheet.totalRow ? [sheet.totalRow] : []);
}

function ReportTable({ sheet }: { sheet: Sheet }) {
  const footers = sheetFooters(sheet);
  if (sheet.rows.length === 0 && footers.length === 0) {
    return <p className="text-sm text-muted-foreground">Nothing in this report.</p>;
  }
  return (
    <div className="rounded-xl border border-border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            {sheet.columns.map((column) => (
              <TableHead key={column}>{column}</TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sheet.rows.map((row, index) => (
            <TableRow key={index}>
              {row.map((cell, cellIndex) => (
                <TableCell key={cellIndex} className={cellIndex === 0 ? "font-medium" : undefined}>
                  {sheet.columns[cellIndex] === "Bill no." && sheet.invoiceIds?.[index] ? (
                    <a
                      href={`/admin/sales?bill=${encodeURIComponent(sheet.invoiceIds[index])}&action=view`}
                      className="text-primary underline underline-offset-2"
                    >
                      {cell}
                    </a>
                  ) : (
                    showCell(sheet.columns[cellIndex] ?? "", cell)
                  )}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
        {footers.length > 0 ? (
          <TableFooter>
            {footers.map((row, index) => (
              <TableRow key={index}>
                {row.map((cell, cellIndex) => (
                  <TableCell key={cellIndex}>
                    {showCell(sheet.columns[cellIndex] ?? "", cell)}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableFooter>
        ) : null}
      </Table>
    </div>
  );
}

function dateOffset(today: string, days: number): string {
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function previousMonth(today: string): { from: string; to: string } {
  const [year = 0, month = 1] = today.split("-").map(Number);
  const start = new Date(Date.UTC(year, month - 2, 1, 12));
  const end = new Date(Date.UTC(year, month - 1, 0, 12));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

function bookNote(books: "new" | "old"): string {
  return books === "old"
    ? "Old book — copied balances. Every bill dated before 26 Oct 2026 that still has a balance is here. The total is every bill in this book, not only this page. The live book is the other choice. Do not add the two lists together."
    : "Live book. Every bill from 26 Oct 2026 that still has a balance is here. The total is every bill in this book, not only this page. Old book — copied balances is the other choice. Do not add the two lists together.";
}

async function loadReport(
  report: ReportId,
  range: { from: string; to: string; date: string; books: "new" | "old" },
  page: number,
  full = false,
  salesExpenseGroup: "day" | "month" = "day",
): Promise<Sheet> {
  const dates = `from=${range.from}&to=${range.to}`;
  if (report === "itemReturns") {
    type ReturnedItem = Omit<
      Database["public"]["Tables"]["invoice_item_returns"]["Row"],
      "id" | "returned_at"
    >;
    const load = (index: number) =>
      apiFetch<{ items: ReturnedItem[]; total: number }>(
        `/api/reports/item-returns?${dates}&page=${index}${full ? "&export=1" : ""}`,
      );
    const first = await load(full ? 1 : page);
    const items = [...first.items];
    if (full) {
      for (let next = 2; next <= Math.ceil(first.total / 100); next += 1) {
        items.push(...(await load(next)).items);
      }
    }
    return {
      columns: [
        "Return date",
        "Bill no.",
        "Customer",
        "Inventory no.",
        "Code",
        "Product",
        "Quantity returned",
        "Unit",
        "Line value removed",
      ],
      rows: items.map((item) => [
        legacyReportDate(item.returned_on),
        item.bill_no,
        item.customer_name,
        item.inventory_no,
        item.product_code,
        item.product_name,
        Number(item.returned_quantity),
        item.unit === "MT" ? "Metres" : "Pieces",
        Number(item.line_value_removed),
      ]),
      invoiceIds: items.map((item) => item.invoice_id),
      total: first.total,
    };
  }
  if (report === "returnEntries") {
    const { payments } = await apiFetch<{
      payments: { paidOn: string; billNo: string; customerName: string; amount: number }[];
    }>(`/api/reports/showrooms?${dates}&salesReturns=1`);
    return {
      columns: ["Date", "Bill no.", "Customer", "Amount"],
      rows: payments.map(({ paidOn, billNo, customerName, amount }) => [
        legacyReportDate(paidOn),
        billNo,
        customerName,
        amount,
      ]),
      totalRow: ["Total", "", "", sumRupees(payments.map(({ amount }) => amount))],
    };
  }
  if (report === "itemSales") {
    type Quantities = {
      unit: string;
      quantity_before_returns?: number;
      quantity_returned?: number;
      quantity_sold: number;
      net_sales: number;
    };
    type Items = {
      products: (Quantities & { code: string; name: string; category?: string | null })[];
      unitTotals: Quantities[];
      productTotal: number;
      includesTrackedReturns: boolean;
    };
    const load = (index: number) =>
      apiFetch<Items>(`/api/reports/item-sales?${dates}&page=${index}${full ? "&export=1" : ""}`);
    const size = full ? 100 : PAGE_SIZE;
    const first = await load(full ? 1 : page);
    const products = [...first.products];
    if (full) {
      for (let next = 2; next <= Math.ceil(first.productTotal / size); next += 1) {
        products.push(...(await load(next)).products);
      }
    }
    const quantityCells = (row: Quantities): SheetCell[] => [
      row.unit === "NO" ? "Pieces" : row.unit === "MT" ? "Metres" : row.unit,
      row.quantity_before_returns ?? "—",
      row.quantity_returned ?? "—",
      row.quantity_sold,
      row.net_sales,
    ];
    return {
      note: first.includesTrackedReturns
        ? "Returns are counted from when tracking was enabled. Earlier returns may already be reflected in Net Sold."
        : "Sold and Returned will appear after the reporting database update.",
      columns: [
        "Product code",
        "Product",
        "Category",
        "Unit",
        "Sold",
        "Returned",
        "Net Sold",
        "Net sales",
      ],
      rows: products.map((row) => [row.code, row.name, row.category || "—", ...quantityCells(row)]),
      totalRows: first.unitTotals.map((row) => ["Total", "", "", ...quantityCells(row)]),
      total: first.productTotal,
    };
  }
  if (report === "salesExpenses") {
    const [{ activity }, { records }] = await Promise.all([
      apiFetch<{ activity: { period: string; sales: number; refunds: number }[] }>(
        `/api/reports/sales-expense-activity?${dates}&group=${salesExpenseGroup}`,
      ),
      apiFetch<{ records: ExpenseRecord[] }>(`/api/expenses?${dates}`),
    ]);
    const monthly = salesExpenseGroup === "month";
    const buckets = new Map(
      activity.map((row) => [row.period, { sales: row.sales, refunds: row.refunds, expenses: 0 }]),
    );
    for (const record of records) {
      const expense = expenseListEntry(record);
      if (!expense) continue;
      const period = monthly ? monthStart(record.entryDate) : record.entryDate;
      const bucket = buckets.get(period) ?? { sales: 0, refunds: 0, expenses: 0 };
      bucket.expenses = sumRupees([bucket.expenses, expense.total]);
      buckets.set(period, bucket);
    }
    const entries = [...buckets.entries()].sort(([left], [right]) => left.localeCompare(right));
    const totalSales = sumRupees(entries.map(([, row]) => row.sales));
    const totalRefunds = sumRupees(entries.map(([, row]) => row.refunds));
    const totalExpenses = sumRupees(entries.map(([, row]) => row.expenses));
    const monthLabel = new Intl.DateTimeFormat("en-IN", {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    });
    return {
      columns: [
        monthly ? "Month" : "Date",
        "Net sales",
        "Return credits",
        "Recorded expenses",
        "Profit",
      ],
      rows: entries.map(([period, row]) => [
        monthly ? monthLabel.format(new Date(`${period}T00:00:00Z`)) : legacyReportDate(period),
        row.sales,
        row.refunds,
        row.expenses,
        profitAfterRefunds(row.sales, row.refunds, row.expenses),
      ]),
      totalRow: [
        "Total",
        totalSales,
        totalRefunds,
        totalExpenses,
        profitAfterRefunds(totalSales, totalRefunds, totalExpenses),
      ],
    };
  }
  if (report === "expenses") {
    const { records } = await apiFetch<{ records: ExpenseRecord[] }>(`/api/expenses?${dates}`);
    const rows = records
      .flatMap((record) => {
        const row = expenseListEntry(record);
        return row ? [row] : [];
      })
      .sort((a, b) => b.record.entryDate.localeCompare(a.record.entryDate));
    return {
      columns: [
        "Date",
        "Category",
        "Description",
        "Paid to",
        "Paid by",
        "Cash",
        "Non-cash",
        "Amount",
      ],
      rows: rows.map((row) => [
        legacyReportDate(row.record.entryDate),
        row.record.category ?? "",
        row.description,
        row.record.payee ?? "",
        row.payments.map(({ method }) => EXPENSE_PAYMENT_LABELS[method]).join(" + "),
        row.cash,
        row.gpayCheque,
        row.total,
      ]),
      totalRow: [
        "Total",
        "",
        "",
        "",
        "",
        sumRupees(rows.map(({ cash }) => cash)),
        sumRupees(rows.map(({ gpayCheque }) => gpayCheque)),
        sumRupees(rows.map(({ total }) => total)),
      ],
    };
  }
  if (report === "stitching") {
    const { orders, total } = await apiFetch<{ orders: StitchingOrder[]; total: number }>(
      `/api/stitching-orders?view=orders&${dates}&dateBy=ordered&page=${page}${full ? "&export=1" : ""}`,
    );
    return {
      columns: [
        "Order no.",
        "Order date",
        "Customer",
        "Phone",
        "Stitching for",
        "Garment",
        "Design",
        "Size",
        "Bag no.",
        "Tailor",
        "Due date",
        "Status",
        "Amount",
      ],
      rows: orders.map((order) => [
        order.orderNo,
        legacyReportDate(order.orderedOn),
        order.customerName,
        order.customerPhone || "",
        order.wearer || order.customerName,
        order.productName,
        order.design ?? "",
        order.size ?? "",
        order.bagNo ?? "—",
        order.tailorName || "Unassigned",
        order.deliveryOn ? legacyReportDate(order.deliveryOn) : "—",
        order.status,
        order.amount,
      ]),
      total,
    };
  }
  if (report === "invoices") {
    const data = await apiFetch<{
      invoices: {
        billNo: string;
        billedOn: string;
        customerName: string;
        customerPhone?: string | null;
        lineCount?: number;
        paymentModes?: string[];
        recordedReturns?: number;
        gross: number;
        discount: number;
        net: number;
      }[];
    }>(`/api/reports/invoices?${dates}`);
    const gross = sumRupees(data.invoices.map((row) => row.gross));
    const discount = sumRupees(data.invoices.map((row) => row.discount));
    const net = sumRupees(data.invoices.map((row) => row.net));
    const detailed = data.invoices.some((row) => row.lineCount !== undefined);
    return {
      columns: [
        "Sl.No.",
        "Invoice No.",
        "Date",
        "Customer Name",
        ...(detailed ? ["Phone", "Items"] : []),
        "Gross Amount",
        "Disc. Amount",
        "Net Amount",
        ...(detailed ? ["Payment", "Recorded returns"] : []),
      ],
      rows: data.invoices.map((row, index) => [
        index + 1,
        row.billNo,
        legacyReportDate(row.billedOn),
        row.customerName,
        ...(detailed ? [row.customerPhone ?? "", row.lineCount ?? ""] : []),
        row.gross,
        row.discount,
        row.net,
        ...(detailed
          ? [
              (row.paymentModes ?? []).map(paymentModeLabel).join(", ") || "—",
              row.recordedReturns ?? "",
            ]
          : []),
      ]),
      totalRow: [
        "Total",
        "",
        "",
        "",
        ...(detailed ? ["", ""] : []),
        gross,
        discount,
        net,
        ...(detailed ? ["", sumRupees(data.invoices.map((row) => row.recordedReturns ?? 0))] : []),
      ],
    };
  }
  if (report === "items" || report === "extract") {
    const path = report === "items" ? "items" : "extract";
    const key = report === "items" ? "items" : "rows";
    const data = await apiFetch<
      Record<
        string,
        {
          billNo: string;
          billedOn: string;
          customerName: string | null;
          inventoryNo: string;
          productCode: string;
          productName: string;
          quantity: number;
          rate: number;
          amount: number;
        }[]
      >
    >(`/api/reports/${path}?${dates}`);
    const rows = data[key] ?? [];
    const withCustomer = report === "extract";
    const quantity = sumQty(rows.map((row) => row.quantity));
    const amount = sumRupees(rows.map((row) => row.amount));
    return {
      columns: [
        "Sl.no.",
        "Showroom",
        "Bill no.",
        "Date",
        ...(withCustomer ? ["Customer"] : []),
        "Inventory no.",
        "Code",
        "Product",
        "HSN",
        "Qty",
        "Rate",
        "Amount",
      ],
      rows: rows.map((row, index) => [
        index + 1,
        "—",
        row.billNo,
        row.billedOn,
        ...(withCustomer ? [row.customerName || "—"] : []),
        row.inventoryNo,
        row.productCode,
        row.productName,
        "—",
        row.quantity,
        row.rate,
        row.amount,
      ]),
      totalRow: [
        "Total",
        "",
        "",
        "",
        ...(withCustomer ? [""] : []),
        "",
        "",
        "",
        "",
        quantity,
        "",
        amount,
      ],
    };
  }
  if (report === "collections") {
    const data = await apiFetch<{
      collections: {
        showroom: string | null;
        billNo: string;
        paidOn: string;
        remarks: string | null;
        mode: string | null;
        amount: number;
      }[];
    }>(`/api/reports/collections?date=${range.date}`);
    return {
      columns: ["Sl No.", "Show Room", "Bill No.", "Date", "Payment Mode", "Remarks", "Amount"],
      rows: data.collections.map((row, index) => [
        index + 1,
        row.showroom || "",
        row.billNo,
        legacyReportDate(row.paidOn),
        paymentModeLabel(row.mode),
        row.remarks || "—",
        row.amount,
      ]),
      totalRow: ["Total", "", "", "", "", "", sumRupees(data.collections.map((row) => row.amount))],
    };
  }
  if (report === "showrooms") {
    const data = await apiFetch<{
      payments: {
        paidOn: string;
        billNo: string;
        customerName: string;
        mode: string | null;
        showroom: string | null;
        amount: number;
      }[];
    }>(`/api/reports/showrooms?${dates}`);
    return {
      columns: ["Date", "Bill no.", "Customer", "Method", "Showroom", "Amount"],
      rows: data.payments.map((row) => [
        row.paidOn,
        row.billNo || "—",
        row.customerName || "—",
        paymentModeLabel(row.mode),
        row.showroom || "—",
        row.amount,
      ]),
      totalRow: ["Total", "", "", "", "", sumRupees(data.payments.map((row) => row.amount))],
    };
  }
  if (report === "pending") {
    const data = await apiFetch<{
      pending: {
        customerName: string;
        billNo: string;
        billedOn: string;
        showroom: string | null;
        invoiced: number;
        paid: number;
        returnCredit: number;
        balance: number;
        status: string;
      }[];
      total: number;
      totals: { invoiced: number; paid: number; returnCredit: number; balance: number };
    }>(
      `/api/reports/pending?books=${range.books}&page=${full ? 1 : page}${full ? "&export=1" : ""}`,
    );
    const start = full ? 0 : (page - 1) * 50;
    return {
      note: bookNote(range.books),
      columns: [
        "Sl.no.",
        "Customer",
        "Showroom",
        "Bill no.",
        "Date",
        "Inv amount",
        "Paid",
        "Return credits",
        "Balance",
        "Status",
      ],
      rows: data.pending.map((row, index) => [
        start + index + 1,
        row.customerName || "—",
        row.showroom || "—",
        row.billNo,
        row.billedOn,
        row.invoiced,
        row.paid,
        row.returnCredit,
        row.balance,
        billStatusLabel(row.status),
      ]),
      total: data.total,
      totalRow: [
        "Total",
        "",
        "",
        "",
        "",
        data.totals.invoiced,
        data.totals.paid,
        data.totals.returnCredit,
        data.totals.balance,
        "",
      ],
    };
  }
  if (report === "mismatch") {
    const data = await apiFetch<{
      mismatches: {
        inventoryNo: string;
        productCode: string;
        productName: string;
        received: number;
        billed: number;
        onHand: number;
        difference: number;
      }[];
    }>("/api/reports/mismatch");
    const received = sumQty(data.mismatches.map((row) => row.received));
    const billed = sumQty(data.mismatches.map((row) => row.billed));
    const onHand = sumQty(data.mismatches.map((row) => row.onHand));
    const difference = sumQty(data.mismatches.map((row) => row.difference));
    return {
      note: "Received is what came in on the number. Billed is the quantity on bills that were not cancelled. On hand is the shelf now. Difference is on hand minus (received − billed). Every inventory number is still on the stock list. This list only highlights the ones that do not add up. None of them have been changed.",
      columns: ["Inventory no.", "Code", "Product", "Received", "Billed", "On hand", "Difference"],
      rows: data.mismatches.map((row) => [
        row.inventoryNo,
        row.productCode,
        row.productName,
        row.received,
        row.billed,
        row.onHand,
        row.difference,
      ]),
      totalRow: ["Total", "", "", received, billed, onHand, difference],
    };
  }
  const data = await apiFetch<{
    returns: {
      billNo: string;
      billedOn: string;
      customerName: string;
      net: number;
      remarks: string | null;
    }[];
  }>(`/api/reports/returns?${dates}`);
  return {
    columns: ["Sl.no.", "Bill no.", "Date", "Customer", "Net", "Remarks"],
    rows: data.returns.map((row, index) => [
      index + 1,
      row.billNo,
      row.billedOn,
      row.customerName,
      row.net,
      row.remarks || "—",
    ]),
    totalRow: ["Total", "", "", "", sumRupees(data.returns.map((row) => row.net)), ""],
  };
}

function sumQty(values: number[]): number {
  return Math.round(values.reduce((sum, value) => sum + value, 0) * 1000) / 1000;
}

function sumRupees(values: number[]): number {
  return values.reduce((sum, value) => (Math.round(sum * 100) + Math.round(value * 100)) / 100, 0);
}
