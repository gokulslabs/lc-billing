import { useDeferredValue, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, MessageSquare, Pencil, Plus, Printer, RotateCcw, XCircle } from "lucide-react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { completeOperation, operationId } from "@/lib/operation-id";
import { isUnrecordedName, type Customer } from "@/lib/customers";
import { formatRupees } from "@/lib/products";
import type { InvoiceDetail, InvoiceItem, InvoiceListRow, InvoiceSummary } from "@/lib/sales";
import {
  billStatusLabel,
  isCollection,
  lineAmount,
  PAYMENT_MODES,
  paymentModeLabel,
  shopToday,
  type BillPay,
  type BillSort,
} from "@/lib/sales";
import { PAGE_SIZE } from "@/lib/paging";
import { rangeProblem } from "@/lib/reports";
import { useUnsavedWork } from "@/hooks/use-unsaved-work";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import {
  CheckoutTailoringDialog,
  type DraftTailoringJob,
} from "@/components/app/CheckoutTailoringDialog";
import { InvoiceCheckout } from "@/components/app/InvoiceCheckout";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { PrintTableButton } from "@/components/app/PrintTableButton";
import {
  escapePrint,
  legacyDate,
  plainAmount,
  printHtmlInSameTab,
  shopHeading,
  slipRow,
} from "@/components/app/ShopSlip";
import { ListFooter } from "@/components/app/ListFooter";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

export const Route = createFileRoute("/_authenticated/admin/sales")({
  head: () => ({
    meta: [
      { title: "Invoices — Ladies Collections" },
      { name: "description", content: "Bills, line items and collections for Ladies Collections." },
    ],
  }),
  validateSearch: z.object({
    view: z.string().optional().catch(undefined),
    books: z.string().optional().catch(undefined),
    bill: z.string().optional().catch(undefined),
    action: z.string().optional().catch(undefined),
    customer: z.string().optional().catch(undefined),
    stitching: z.coerce.string().optional().catch(undefined),
  }),
  component: SalesPage,
});

const invoiceWorkspace = "grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]";

const BILL_ACTIONS = ["view", "edit", "receipt", "return", "share", "cancel"] as const;
type BillAction = (typeof BILL_ACTIONS)[number];
type InvoicePeriod = "month" | "day" | "range" | "all";

const monthLabels = Array.from({ length: 12 }, (_, month) =>
  new Intl.DateTimeFormat("en-IN", { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2020, month, 1)),
  ),
);

function SalesPage() {
  const search = Route.useSearch();
  const navigate = Route.useNavigate();
  const { bill: billId, view } = search;
  const newEntry = view === "new" && !!billId;
  const action =
    BILL_ACTIONS.find((mode) => mode === search.action) ?? (newEntry ? "edit" : "view");
  const creating = !billId && view === "new";
  const inList = !billId && !creating;
  const tab =
    ["items", "due", "pending", "unrecorded", "close"].find((key) => key === view) ?? "bills";
  const listSearch = { view: tab === "bills" ? undefined : tab, books: search.books };

  function openBill(id: string, mode: BillAction = "view") {
    void navigate({ search: { ...listSearch, bill: id, action: mode }, replace: true });
  }

  function backToList() {
    void navigate({ search: listSearch, replace: true });
  }

  return (
    <>
      <div hidden={!inList}>
        <SalesHome
          active={inList}
          onOpen={openBill}
          onNew={() => void navigate({ search: { view: "new" }, replace: true })}
          tab={tab}
          onTab={(next) =>
            void navigate({ search: { view: next === "bills" ? undefined : next }, replace: true })
          }
          books={search.books === "old" ? "old" : "new"}
        />
      </div>
      {billId ? (
        <BillScreen
          key={`${billId}:${action}`}
          id={billId}
          action={action}
          newEntry={newEntry}
          onEdit={() => openBill(billId, "edit")}
          onBack={backToList}
        />
      ) : creating ? (
        <InvoiceCheckout
          customerId={search.customer ?? null}
          stitchingNo={search.stitching ?? null}
          onBack={backToList}
          onCreated={(id) => openBill(id, "view")}
        />
      ) : null}
    </>
  );
}

function SalesHome({
  active,
  onOpen,
  onNew,
  tab,
  onTab,
  books,
}: {
  active: boolean;
  onOpen: (id: string, mode?: BillAction) => void;
  onNew: () => void;
  tab: string;
  onTab: (tab: string) => void;
  books: "new" | "old";
}) {
  const today = shopToday();
  const thisYear = Number(today.slice(0, 4));
  const [q, setQ] = useState("");
  const [billNumber, setBillNumber] = useState("");
  const deferred = useDebouncedValue(q.trim());
  const [period, setPeriod] = useState<InvoicePeriod>("month");
  const [year, setYear] = useState(thisYear);
  const [month, setMonth] = useState(Number(today.slice(5, 7)));
  const [date, setDate] = useState(today);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [pay, setPay] = useState<BillPay>("all");
  const [sort, setSort] = useState<BillSort>("date");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const monthFrom = `${year}-${String(month).padStart(2, "0")}-01`;
  const monthTo = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const listFrom =
    period === "all" ? "" : period === "day" ? date : period === "month" ? monthFrom : from;
  const listTo =
    period === "all" ? "" : period === "day" ? date : period === "month" ? monthTo : to;
  const dateProblem = period === "all" ? null : rangeProblem(listFrom, listTo);
  const showFilters = tab === "bills" || tab === "items";

  function changePeriod(next: InvoicePeriod) {
    setPeriod(next);
    setPage(1);
  }

  const bills = useQuery({
    queryKey: ["invoices", deferred, listFrom, listTo, pay, sort, direction, page],
    enabled: active && tab === "bills" && !dateProblem,
    queryFn: () =>
      apiFetch<{ invoices: InvoiceListRow[]; total: number }>(
        `/api/invoices${query({ q: deferred, from: listFrom, to: listTo, page, pay, sort, dir: direction })}`,
      ),
  });
  const openExact = useMutation({
    mutationFn: (billNo: string) =>
      apiFetch<{ id: string }>(`/api/invoices/lookup?billNo=${encodeURIComponent(billNo)}`),
    onSuccess: ({ id }) => onOpen(id),
    onError: (error: Error) => toast.error(error.message),
  });
  const items = useQuery({
    queryKey: ["invoice-items", deferred, listFrom, listTo, page],
    enabled: active && tab === "items" && !dateProblem,
    queryFn: () =>
      apiFetch<{ items: InvoiceItem[]; total: number; invoiceTotal: number }>(
        `/api/invoices/items${query({ q: deferred, from: listFrom, to: listTo, page })}`,
      ),
  });
  const rows = bills.data?.invoices ?? [];
  async function loadBillsPrint() {
    const data = await apiFetch<{ invoices: InvoiceSummary[] }>(
      `/api/invoices${query({ q: deferred, from: listFrom, to: listTo, pay, sort, dir: direction, export: true })}`,
    );
    return {
      columns: [
        "Sl.No.",
        "Invoice No.",
        "Date",
        "Customer Name",
        "Gross Amt",
        "Disc Amt",
        "Net Amt",
      ],
      lines:
        listFrom && listTo
          ? [`From date : ${legacyDate(listFrom)}`, `To date : ${legacyDate(listTo)}`]
          : ["All dates"],
      rows: data.invoices.map((bill, index) => [
        index + 1,
        bill.billNo,
        legacyDate(bill.billedOn),
        bill.customerName,
        plainAmount(bill.gross),
        plainAmount(bill.discount),
        plainAmount(bill.total),
      ]),
    };
  }
  async function loadBillsExport() {
    const data = await apiFetch<{ invoices: InvoiceSummary[] }>(
      `/api/invoices${query({ q: deferred, from: listFrom, to: listTo, pay, sort, dir: direction, export: true })}`,
    );
    return {
      columns: [
        "Bill no.",
        "Date",
        "Customer",
        "Gross",
        "Discount",
        "Net",
        "Collected",
        "Return credit",
        "Historical paid correction",
        "Balance",
        "Refund or credit due",
        "Status",
      ],
      rows: data.invoices.map((bill) => [
        bill.billNo,
        bill.billedOn,
        bill.customerName,
        bill.gross,
        bill.discount,
        bill.total,
        bill.collected,
        bill.returnCredit,
        bill.historicalPaidAmount ?? 0,
        bill.balance,
        bill.refundDue,
        billStatusLabel(bill.status),
      ]),
    };
  }

  function chooseSort(column: BillSort) {
    setPage(1);
    if (sort === column) {
      setDirection((current) => (current === "asc" ? "desc" : "asc"));
      return;
    }
    setSort(column);
    setDirection(column === "customer" || column === "bill" || column === "date" ? "asc" : "desc");
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-5 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-semibold">Invoices</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Create invoices, review payments, and open receipts.
          </p>
        </div>
        <Button type="button" onClick={onNew}>
          <Plus aria-hidden /> New invoice
        </Button>
      </header>
      <Tabs
        value={tab}
        onValueChange={(next) => {
          onTab(next);
          setPage(1);
        }}
      >
        <TabsList className="h-auto w-full justify-start overflow-x-auto sm:w-auto sm:max-w-full">
          <TabsTrigger value="bills">Bills</TabsTrigger>
          <TabsTrigger value="items">Items</TabsTrigger>
          <TabsTrigger value="due">Who owes</TabsTrigger>
          <TabsTrigger value="pending">Pending</TabsTrigger>
          <TabsTrigger value="unrecorded">Not recorded</TabsTrigger>
          <TabsTrigger value="close">Day close</TabsTrigger>
        </TabsList>
        {showFilters ? (
          <section
            className="mt-4 space-y-3 rounded-xl border bg-card p-4"
            aria-label="Invoice filters"
          >
            <div className="flex flex-wrap items-end gap-3">
              <div className="min-w-44 flex-1 space-y-1">
                <Label htmlFor="sales-search">Search invoices</Label>
                <Input
                  id="sales-search"
                  value={q}
                  placeholder="Name, phone, book or invoice no."
                  onChange={(event) => {
                    setQ(event.target.value);
                    setPage(1);
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="invoice-date">Invoice date</Label>
                <Input
                  type="date"
                  id="invoice-date"
                  value={period === "day" ? date : ""}
                  onChange={(event) => {
                    if (event.target.value) {
                      setDate(event.target.value);
                      changePeriod("day");
                    } else changePeriod("month");
                  }}
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="invoice-month">Month</Label>
                <select
                  id="invoice-month"
                  className="block h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={month}
                  onChange={(event) => {
                    setMonth(Number(event.target.value));
                    changePeriod("month");
                  }}
                >
                  {monthLabels.map((name, index) => (
                    <option key={name} value={index + 1}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="invoice-year">Year</Label>
                <select
                  id="invoice-year"
                  className="block h-9 w-full rounded-md border bg-background px-2 text-sm"
                  value={year}
                  onChange={(event) => {
                    setYear(Number(event.target.value));
                    changePeriod("month");
                  }}
                >
                  {Array.from({ length: thisYear - 1999 }, (_, index) => thisYear - index).map(
                    (option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ),
                  )}
                </select>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Button
                size="sm"
                type="button"
                variant={period === "month" ? "secondary" : "outline"}
                onClick={() => changePeriod("month")}
              >
                Selected month
              </Button>
              <Button
                size="sm"
                type="button"
                variant={period === "day" && date === today ? "secondary" : "outline"}
                onClick={() => {
                  setDate(today);
                  changePeriod("day");
                }}
              >
                Today
              </Button>
              <Button
                size="sm"
                type="button"
                variant={period === "all" ? "secondary" : "outline"}
                onClick={() => changePeriod("all")}
              >
                All dates
              </Button>
              <Button
                size="sm"
                type="button"
                variant={period === "range" ? "secondary" : "outline"}
                onClick={() => changePeriod("range")}
              >
                Date range
              </Button>
            </div>
            {period === "range" ? (
              <div className="flex flex-wrap gap-3">
                <label className="space-y-1 text-sm">
                  From date
                  <Input
                    type="date"
                    value={from}
                    onChange={(event) => {
                      setFrom(event.target.value);
                      setPage(1);
                    }}
                  />
                </label>
                <label className="space-y-1 text-sm">
                  To date
                  <Input
                    type="date"
                    value={to}
                    onChange={(event) => {
                      setTo(event.target.value);
                      setPage(1);
                    }}
                  />
                </label>
              </div>
            ) : null}
            {dateProblem ? (
              <p role="alert" className="text-sm text-destructive">
                {dateProblem}
              </p>
            ) : null}
            <details className="border-t pt-3">
              <summary className="cursor-pointer text-sm font-medium">More options</summary>
              <div className="mt-3 flex flex-wrap items-end gap-3">
                {tab === "bills" ? (
                  <>
                    <Select
                      value={pay}
                      onValueChange={(value) => {
                        setPay(value as BillPay);
                        setPage(1);
                      }}
                    >
                      <SelectTrigger className="w-40" aria-label="Payment status">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">All statuses</SelectItem>
                        <SelectItem value="unpaid">Not paid in full</SelectItem>
                        <SelectItem value="paid">Paid in full</SelectItem>
                      </SelectContent>
                    </Select>
                    <Select value={sort} onValueChange={(value) => chooseSort(value as BillSort)}>
                      <SelectTrigger className="w-40" aria-label="Sort invoices by">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="date">Invoice date</SelectItem>
                        <SelectItem value="bill">Invoice number</SelectItem>
                        <SelectItem value="customer">Customer</SelectItem>
                        <SelectItem value="gross">Gross amount</SelectItem>
                        <SelectItem value="discount">Discount</SelectItem>
                        <SelectItem value="net">Net amount</SelectItem>
                        <SelectItem value="collected">Amount collected</SelectItem>
                        <SelectItem value="balance">Balance due</SelectItem>
                      </SelectContent>
                    </Select>
                    <Button
                      type="button"
                      variant="outline"
                      onClick={() => {
                        setDirection(direction === "asc" ? "desc" : "asc");
                        setPage(1);
                      }}
                    >
                      {direction === "asc" ? "Ascending" : "Descending"}
                    </Button>
                  </>
                ) : null}
                <form
                  className="flex flex-wrap items-end gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (billNumber.trim() && !openExact.isPending)
                      openExact.mutate(billNumber.trim());
                  }}
                >
                  <div className="space-y-1">
                    <Label htmlFor="exact-bill-number">Find exact invoice no.</Label>
                    <Input
                      id="exact-bill-number"
                      value={billNumber}
                      onChange={(event) => setBillNumber(event.target.value)}
                    />
                  </div>
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={!billNumber.trim() || openExact.isPending}
                  >
                    Open invoice
                  </Button>
                </form>
              </div>
            </details>
          </section>
        ) : null}
        <TabsContent value="bills" className="space-y-3">
          <section className="min-w-0 rounded-xl border bg-card" aria-label="Invoice list">
            <div className="flex flex-wrap items-center justify-between gap-2 p-4">
              <h2 className="font-semibold">Invoice list</h2>
              {!dateProblem && bills.data ? (
                <p className="text-sm text-muted-foreground">
                  {bills.data.total.toLocaleString("en-IN")} invoices
                </p>
              ) : null}
            </div>
            {!dateProblem && bills.isLoading ? (
              <p role="status" className="px-4 pb-4 text-sm">
                Loading invoices…
              </p>
            ) : null}
            {!dateProblem && bills.error ? (
              <p role="alert" className="px-4 pb-4 text-sm text-destructive">
                {bills.error.message}
              </p>
            ) : null}
            {!dateProblem && bills.isSuccess && !rows.length ? (
              <p className="px-4 pb-4 text-sm text-muted-foreground">
                No invoices match these filters.
              </p>
            ) : null}
            {!dateProblem && rows.length > 0 ? (
              <>
                <Table>
                  <TableHeader className="bg-muted/40">
                    <TableRow>
                      <SortHead
                        label="Invoice"
                        column="bill"
                        sort={sort}
                        direction={direction}
                        onSort={chooseSort}
                      />
                      <SortHead
                        label="Customer"
                        column="customer"
                        sort={sort}
                        direction={direction}
                        onSort={chooseSort}
                      />
                      <SortHead
                        label="Date"
                        column="date"
                        sort={sort}
                        direction={direction}
                        onSort={chooseSort}
                      />
                      <TableHead>Items</TableHead>
                      <TableHead>Payment</TableHead>
                      <SortHead
                        label="Amount"
                        column="net"
                        sort={sort}
                        direction={direction}
                        onSort={chooseSort}
                      />
                      <TableHead className="text-right">Actions</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.map((bill) => (
                      <TableRow key={bill.id}>
                        <TableCell>
                          <Button
                            variant="link"
                            size="sm"
                            className="h-auto p-0 font-semibold tabular-nums"
                            onClick={() => onOpen(bill.id, "view")}
                          >
                            {bill.billNo}
                          </Button>
                        </TableCell>
                        <TableCell>
                          <Link
                            to="/admin/customers/$customerId"
                            params={{ customerId: bill.customerId }}
                            className="block min-w-32 font-medium hover:underline"
                          >
                            {bill.customerName || "Customer not recorded"}
                          </Link>
                          {bill.customerPhone ? (
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {bill.customerPhone}
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {slashDate(bill.billedOn)}
                        </TableCell>
                        <TableCell className="tabular-nums">{bill.itemCount ?? "—"}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {bill.paymentModes?.length
                              ? bill.paymentModes.map((mode) => (
                                  <Badge
                                    key={mode}
                                    variant="secondary"
                                    className="whitespace-nowrap"
                                  >
                                    {paymentModeLabel(mode)}
                                  </Badge>
                                ))
                              : null}
                            {bill.status !== "paid" || !bill.paymentModes?.length ? (
                              <Badge
                                variant={bill.status === "cancelled" ? "destructive" : "outline"}
                                className="whitespace-nowrap"
                              >
                                {bill.status === "open" && bill.balance > 0
                                  ? "Payment due"
                                  : billStatusLabel(bill.status)}
                              </Badge>
                            ) : null}
                          </div>
                        </TableCell>
                        <TableCell className="whitespace-nowrap tabular-nums">
                          <p className="font-semibold">{formatRupees(bill.total)}</p>
                          {bill.discount > 0 ? (
                            <p className="text-xs text-muted-foreground">
                              {formatRupees(bill.discount)} discount
                            </p>
                          ) : null}
                          {bill.returnCredit > 0 ? (
                            <p className="text-xs">
                              Return credit {formatRupees(bill.returnCredit)}
                            </p>
                          ) : null}
                          {bill.refundDue > 0 ? (
                            <p className="text-xs font-medium">
                              Refund or credit due {formatRupees(bill.refundDue)}
                            </p>
                          ) : null}
                          {bill.balance > 0 && bill.status !== "cancelled" ? (
                            <p className="text-xs text-muted-foreground">
                              {formatRupees(bill.balance)} due
                            </p>
                          ) : null}
                        </TableCell>
                        <TableCell>
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`View invoice ${bill.billNo}`}
                              title="View invoice"
                              onClick={() => onOpen(bill.id, "view")}
                            >
                              <Eye aria-hidden />
                            </Button>
                            {bill.status !== "cancelled" ? (
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`Edit invoice ${bill.billNo}`}
                                title="Edit invoice"
                                onClick={() => onOpen(bill.id, "edit")}
                              >
                                <Pencil aria-hidden />
                              </Button>
                            ) : null}
                            {bill.status !== "cancelled" && bill.status !== "draft" ? (
                              <>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  title="Return items"
                                  aria-label={`Return items for invoice ${bill.billNo}`}
                                  onClick={() => onOpen(bill.id, "return")}
                                >
                                  <RotateCcw aria-hidden />
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="icon"
                                  title="Share invoice"
                                  aria-label={`Share invoice ${bill.billNo}`}
                                  onClick={() => onOpen(bill.id, "share")}
                                >
                                  <MessageSquare aria-hidden />
                                </Button>
                              </>
                            ) : null}
                            <Button
                              variant="ghost"
                              size="icon"
                              title="Preview receipt"
                              aria-label={`Preview receipt for invoice ${bill.billNo}`}
                              onClick={() => onOpen(bill.id, "receipt")}
                            >
                              <Printer aria-hidden />
                            </Button>
                            {bill.status !== "cancelled" ? (
                              <Button
                                variant="ghost"
                                size="icon"
                                title="Cancel invoice"
                                aria-label={`Cancel invoice ${bill.billNo}`}
                                onClick={() => onOpen(bill.id, "cancel")}
                              >
                                <XCircle aria-hidden />
                              </Button>
                            ) : null}
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                <div className="border-t border-border p-4">
                  <ListFooter
                    page={page}
                    total={bills.data?.total ?? 0}
                    shown={rows.length}
                    onPage={setPage}
                  />
                </div>
              </>
            ) : null}
          </section>
          {!dateProblem ? (
            <div className="flex flex-wrap gap-2">
              <ExportExcelButton
                filename="bills"
                load={async () => [{ name: "Bills", ...(await loadBillsExport()) }]}
              />
              <PrintTableButton title="Invoice List (Date)" load={loadBillsPrint} />
            </div>
          ) : null}
        </TabsContent>
        <TabsContent value="items" className="space-y-4">
          {!dateProblem ? (
            <>
              <ExportExcelButton
                filename="bill-items"
                load={async () => {
                  const data = await apiFetch<{ items: InvoiceItem[] }>(
                    `/api/invoices/items${query({ q: deferred, from: listFrom, to: listTo, export: true })}`,
                  );
                  return [
                    {
                      name: "Bill items",
                      columns: [
                        "Bill no.",
                        "Date",
                        "Customer",
                        "Inventory no.",
                        "Code",
                        "Group",
                        "Product",
                        "Qty",
                        "Rate",
                        "Amount",
                      ],
                      rows: data.items.map((item) => [
                        item.billNo,
                        item.billedOn,
                        item.customerName,
                        item.inventoryNo,
                        item.productCode,
                        item.groupName,
                        item.productName,
                        item.quantity,
                        item.rate,
                        item.amount,
                      ]),
                    },
                  ];
                }}
              />
              {items.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
              {items.error instanceof Error ? (
                <p className="text-sm text-destructive">{items.error.message}</p>
              ) : null}
              {(items.data?.items.length ?? 0) === 0 && !items.isLoading ? (
                <p className="text-sm text-muted-foreground">No bill lines yet.</p>
              ) : null}
              {(items.data?.items.length ?? 0) > 0 ? (
                <div className="rounded-2xl border border-border bg-card">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Bill no.</TableHead>
                        <TableHead>Date</TableHead>
                        <TableHead>Customer</TableHead>
                        <TableHead>Inventory no.</TableHead>
                        <TableHead>Product</TableHead>
                        <TableHead>Qty</TableHead>
                        <TableHead>Rate</TableHead>
                        <TableHead>Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(items.data?.items ?? []).map((item) => (
                        <TableRow key={item.id}>
                          <TableCell>{item.billNo}</TableCell>
                          <TableCell>{item.billedOn}</TableCell>
                          <TableCell>{item.customerName}</TableCell>
                          <TableCell>{item.inventoryNo}</TableCell>
                          <TableCell>
                            {item.productCode} · {item.productName}
                          </TableCell>
                          <TableCell>{item.quantity}</TableCell>
                          <TableCell>{formatRupees(item.rate)}</TableCell>
                          <TableCell>{formatRupees(item.amount)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              ) : null}
              {(items.data?.items.length ?? 0) > 0 ? (
                <p className="text-sm text-muted-foreground">Lines from the bills on this page.</p>
              ) : null}
              <ListFooter
                page={page}
                total={items.data?.invoiceTotal ?? 0}
                shown={Math.min(
                  PAGE_SIZE,
                  Math.max(0, (items.data?.invoiceTotal ?? 0) - (page - 1) * PAGE_SIZE),
                )}
                onPage={setPage}
              />
            </>
          ) : null}
        </TabsContent>
        <TabsContent value="due">
          <DueList onOpen={onOpen} initialBooks={books} />
        </TabsContent>
        <TabsContent value="unrecorded">
          <UnrecordedBills onOpen={onOpen} />
        </TabsContent>
        <TabsContent value="pending">
          <PendingPromises onOpen={onOpen} />
        </TabsContent>
        <TabsContent value="close">
          <DayClose />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function BillScreen({
  id,
  action,
  newEntry,
  onEdit,
  onBack,
}: {
  id: string;
  action: BillAction;
  newEntry: boolean;
  onEdit: () => void;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const isAdmin = useIsAdmin();
  const [editConfirmed, setEditConfirmed] = useState(false);
  const [receiptOpen, setReceiptOpen] = useState(action === "receipt");
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [discountOpen, setDiscountOpen] = useState(false);
  const [replacement, setReplacement] = useState<{
    line: InvoiceDetail["lines"][number];
    customerId: string;
  } | null>(null);
  const [replacementPending, setReplacementPending] = useState(false);
  const [priceEdit, setPriceEdit] = useState<InvoiceDetail["lines"][number] | null>(null);
  const receiptFrame = useRef<HTMLIFrameElement>(null);
  const bill = useQuery({
    queryKey: ["invoice", id],
    queryFn: () => apiFetch<{ invoice: InvoiceDetail }>(`/api/invoices/${id}`),
  });
  const invoice = bill.data?.invoice;
  const requiresEditConfirmation = Boolean(
    action === "edit" && invoice && !invoice.historicallyPaid && !newEntry && invoice.status !== "draft" && !editConfirmed,
  );
  const editable = action === "edit" && !requiresEditConfirmation && !invoice?.historicallyPaid;
  const canReturn = (editable || action === "return") && invoice?.status !== "cancelled" && !invoice?.historicallyPaid;
  const canCancel = (editable || action === "cancel") && invoice?.status !== "cancelled" && !invoice?.historicallyPaid;
  const loadedId = invoice?.id;
  useEffect(() => {
    if (!loadedId) return;
    if (action === "return" || action === "cancel") {
      document.getElementById(`invoice-${action}`)?.scrollIntoView({ block: "start" });
    }
    if (action === "share") document.getElementById("invoice-share")?.focus();
  }, [loadedId, action]);

  function closeReceipt() {
    setReceiptOpen(false);
    if (action === "receipt") onBack();
  }

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["invoice", id] });
    void queryClient.invalidateQueries({ queryKey: ["invoices"] });
    void queryClient.invalidateQueries({ queryKey: ["invoice-items"] });
    void queryClient.invalidateQueries({ queryKey: ["inventory"] });
    for (const key of [
      "invoice-pending-promises",
      "invoices-due",
      "invoices-unrecorded",
      "day-close",
      "reports",
      "report-analytics",
      "advanced-analytics",
      "customer-history",
      "customers",
      "store-overview",
    ]) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  };

  const invoiceLines = invoice ? (
    <section
      id="invoice-return"
      aria-label="Invoice items"
      className="scroll-mt-16 rounded-xl border border-border bg-card"
    >
      <Table>
        <TableHeader>
          <TableRow>
            {newEntry ? <TableHead>No.</TableHead> : null}
            <TableHead>Inventory no.</TableHead>
            <TableHead>Code</TableHead>
            <TableHead>Group</TableHead>
            <TableHead>Product</TableHead>
            <TableHead>Qty</TableHead>
            <TableHead>Rate</TableHead>
            <TableHead>Discount</TableHead>
            <TableHead>Status</TableHead>
            <TableHead>Amount</TableHead>
            {canReturn ? <TableHead>Actions</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {invoice.lines.length === 0 ? (
            <TableRow>
              <TableCell
                colSpan={9 + Number(newEntry) + Number(canReturn)}
                className="text-muted-foreground"
              >
                No lines yet.
              </TableCell>
            </TableRow>
          ) : null}
          {invoice.lines.map((line, index) => (
            <TableRow key={line.id}>
              {newEntry ? <TableCell>{index + 1}</TableCell> : null}
              <TableCell className="font-medium">
                {line.stitchingOrderId ? (
                  <a
                    className="text-primary hover:underline"
                    href={`/admin/stitching?order=${encodeURIComponent(line.stitchingOrderId)}`}
                  >
                    Order {line.inventoryNo}
                  </a>
                ) : (
                  line.inventoryNo
                )}
              </TableCell>
              <TableCell>{line.productCode}</TableCell>
              <TableCell>{line.groupName}</TableCell>
              <TableCell>{line.productName}</TableCell>
              <TableCell>{line.quantity}</TableCell>
              <TableCell>{formatRupees(line.rate)}</TableCell>
              <TableCell>{formatRupees(line.discount)}</TableCell>
              <TableCell className="capitalize">{line.status}</TableCell>
              <TableCell>{formatRupees(line.amount)}</TableCell>
              {canReturn ? (
                <TableCell className="text-right">
                  {editable &&
                    !newEntry &&
                    invoice.status !== "draft" &&
                    line.stockLinked &&
                    !isUnrecordedName(invoice.customerName) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="mb-2"
                        aria-label={`Edit ${line.inventoryNo}`}
                        onClick={() => setPriceEdit(line)}
                      >
                        Edit
                      </Button>
                    )}
                  {editable &&
                    !newEntry &&
                    invoice.status !== "draft" &&
                    line.stockLinked &&
                    !isUnrecordedName(invoice.customerName) && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="mb-2"
                        aria-label={`Replace ${line.inventoryNo}`}
                        onClick={() => setReplacement({ line, customerId: invoice.customerId })}
                      >
                        Replace
                      </Button>
                    )}
                  <ReturnLine
                    line={line}
                    invoiceId={invoice.id}
                    onSaved={refresh}
                    removeFromBill={
                      newEntry && invoice.collected === 0 && invoice.returnCredit === 0
                    }
                    recordHistory={invoice.status !== "draft"}
                  />
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </section>
  ) : null;

  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-8 p-6 md:p-10">
      <div className="space-y-6">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-3">
              <h1 className="text-4xl font-semibold">
                {newEntry ? "New invoice" : invoice ? `Bill ${invoice.billNo}` : "Bill"}
              </h1>
              {invoice ? (
                <ExportExcelButton
                  filename={`bill-${invoice.billNo}`}
                  load={async () => [
                    {
                      name: "Lines",
                      columns: ["Inventory no.", "Code", "Product", "Qty", "Rate", "Amount"],
                      rows: invoice.lines.map((line) => [
                        line.inventoryNo,
                        line.productCode,
                        line.productName,
                        line.quantity,
                        line.rate,
                        line.amount,
                      ]),
                    },
                    {
                      name: "Payments",
                      columns: ["Date", "Mode", "Showroom", "Amount"],
                      rows: invoice.payments.map((payment) => [
                        payment.paidOn,
                        payment.mode ?? "",
                        payment.showroom ?? "",
                        payment.amount,
                      ]),
                    },
                  ]}
                />
              ) : null}
            </div>
            {invoice ? (
              <p className="mt-2 text-sm text-muted-foreground">
                <Link
                  to="/admin/customers/$customerId"
                  params={{ customerId: invoice.customerId }}
                  className="hover:underline"
                >
                  {invoice.customerName}
                </Link>{" "}
                · {newEntry ? `Bill ${invoice.billNo} · ` : ""}
                {invoice.billedOn} · {billStatusLabel(invoice.status)}
              </p>
            ) : null}
            {editable &&
            invoice &&
            invoice.status !== "cancelled" &&
            !invoice.historicallyPaid &&
            !invoice.lines.some((line) => line.stitchingOrderId) ? (
              <ChangeBillCustomer invoice={invoice} onSaved={refresh} />
            ) : null}
          </div>
          <Button variant="outline" className="shrink-0 rounded-full" onClick={onBack}>
            {newEntry ? "Bill list" : "Back"}
          </Button>
        </div>
        {invoice && !newEntry ? (
          <section
            className="space-y-4 rounded-xl border bg-card p-4 print:hidden md:p-5"
            aria-label="Invoice summary"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="font-semibold">Invoice summary</h2>
              <div className="flex flex-wrap gap-2">
                {!editable && invoice.status !== "cancelled" && !invoice.historicallyPaid ? (
                  <Button type="button" variant="outline" onClick={onEdit}>
                    <Pencil aria-hidden /> Edit invoice
                  </Button>
                ) : null}
                <Button type="button" variant="outline" onClick={() => setReceiptOpen(true)}>
                  <Printer aria-hidden /> Preview receipt
                </Button>
                {invoice.status !== "cancelled" && invoice.status !== "draft" ? (
                  <Button asChild variant="outline">
                    <a
                      id="invoice-share"
                      href={invoiceWhatsAppUrl(invoice)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Share on WhatsApp
                    </a>
                  </Button>
                ) : null}
              </div>
            </div>
            <dl className="grid grid-cols-2 gap-3 md:grid-cols-5">
              {[
                {
                  label: "Subtotal",
                  value:
                    invoice.gross ??
                    invoice.lines.reduce(
                      (sum, line) => sum + lineAmount(line.quantity, line.rate),
                      0,
                    ),
                },
                {
                  label: "Discount",
                  value:
                    invoice.discount ?? invoice.lines.reduce((sum, line) => sum + line.discount, 0),
                },
                { label: "Invoice total", value: invoice.total },
                { label: "Collected", value: invoice.collected },
                ...(invoice.historicallyPaid ? [{ label: "Historical paid correction", value: invoice.historicalPaidAmount ?? 0 }] : []),
                ...(invoice.returnCredit > 0
                  ? [{ label: "Return credit", value: invoice.returnCredit }]
                  : []),
                { label: "Balance due", value: invoice.balance },
                ...(invoice.refundDue > 0
                  ? [{ label: "Refund or credit due", value: invoice.refundDue }]
                  : []),
              ].map(({ label, value }) => (
                <div key={label} className="min-w-0 rounded-lg bg-muted/40 p-3">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="mt-1 font-semibold tabular-nums">{formatRupees(value)}</dd>
                </div>
              ))}
            </dl>
            {invoice.refundDue > 0 ? (
              <p className="text-sm">
                Check the original payment before issuing a refund or customer credit. Returning an
                item does not send money.
              </p>
            ) : null}
            {editable && invoice.status !== "cancelled" && invoice.balance > 0 ? (
              <details className="border-t pt-3" open>
                <summary className="cursor-pointer text-sm font-medium">Record payment</summary>
                <div className="mt-3 max-w-xl">
                  <CollectForm
                    key={`${invoice.id}-${invoice.balance}`}
                    invoiceId={invoice.id}
                    billNo={invoice.billNo}
                    balance={invoice.balance}
                    onSaved={refresh}
                  />
                </div>
              </details>
            ) : null}
          </section>
        ) : null}
      </div>
      {bill.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {bill.error instanceof Error ? (
        <p className="text-sm text-destructive">{bill.error.message}</p>
      ) : null}
      {invoice?.remarks ? (
        <p className="whitespace-pre-wrap text-sm text-muted-foreground">
          {invoice.status === "cancelled" ? "Reason: " : "Notes: "}
          {invoice.remarks}
        </p>
      ) : null}
      {invoice?.historicallyPaid ? (
        <section className="space-y-3 rounded-xl border bg-card p-4">
          <p className="text-sm">This bill was marked paid as a historical correction. Payment details remain unchanged.</p>
          {isAdmin ? <ReopenHistoricalBill invoice={invoice} onSaved={refresh} /> : null}
        </section>
      ) : null}
      {editable && invoice && invoice.status !== "cancelled" ? (
        <div className={newEntry ? invoiceWorkspace : undefined}>
          <div className="min-w-0 space-y-4">
            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-3 font-semibold">Items</h2>
              <LineForm invoiceId={invoice.id} onSaved={refresh} newEntry={newEntry} />
              {!newEntry &&
                invoice.status !== "draft" &&
                !isUnrecordedName(invoice.customerName) && (
                  <PostedInvoiceTailoring invoice={invoice} onSaved={refresh} />
                )}
            </section>
            {newEntry ? invoiceLines : null}
          </div>
          {newEntry ? (
            <aside className="space-y-3 rounded-xl border bg-card p-4" aria-label="Invoice summary">
              <h2 className="font-semibold">Summary</h2>
              <dl className="space-y-2 text-sm">
                <div className="flex justify-between gap-3">
                  <dt>Customer</dt>
                  <dd className="text-right font-medium">{invoice.customerName}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Item lines</dt>
                  <dd>{invoice.lines.length}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Total</dt>
                  <dd className="font-semibold">{formatRupees(invoice.total)}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt>Collected</dt>
                  <dd>{formatRupees(invoice.collected)}</dd>
                </div>
                {invoice.historicallyPaid ? (
                  <div className="flex justify-between gap-3"><dt>Historical paid correction</dt>
                    <dd>{formatRupees(invoice.historicalPaidAmount ?? 0)}</dd></div>
                ) : null}
                {invoice.returnCredit > 0 ? (
                  <div className="flex justify-between gap-3">
                    <dt>Return credit</dt>
                    <dd>{formatRupees(invoice.returnCredit)}</dd>
                  </div>
                ) : null}
                {invoice.refundDue > 0 ? (
                  <div className="flex justify-between gap-3">
                    <dt>Refund or credit due</dt>
                    <dd>{formatRupees(invoice.refundDue)}</dd>
                  </div>
                ) : null}
                <div className="flex justify-between gap-3 border-t pt-2">
                  <dt>Balance due</dt>
                  <dd className="font-semibold">{formatRupees(invoice.balance)}</dd>
                </div>
              </dl>
              {invoice.lines.length > 0 ? (
                <div className="flex flex-wrap gap-2">
                  {invoice.balance > 0 ? (
                    <Button
                      type="button"
                      aria-expanded={paymentOpen}
                      onClick={() => setPaymentOpen(!paymentOpen)}
                    >
                      {paymentOpen ? "Close payment" : "Add payment"}
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setDiscountOpen(!discountOpen)}
                  >
                    {discountOpen ? "Close discount" : "Edit discount"}
                  </Button>
                  <Button type="button" variant="outline" onClick={() => setReceiptOpen(true)}>
                    Print bill
                  </Button>
                </div>
              ) : null}
              {discountOpen && invoice.lines.length ? (
                <InvoiceDiscountForm
                  invoice={invoice}
                  onSaved={() => {
                    setDiscountOpen(false);
                    refresh();
                  }}
                />
              ) : null}
              {paymentOpen && invoice.balance > 0 ? (
                <div className="border-t pt-3">
                  <CollectForm
                    key={invoice.balance}
                    invoiceId={invoice.id}
                    billNo={invoice.billNo}
                    balance={invoice.balance}
                    onSaved={() => {
                      setPaymentOpen(false);
                      refresh();
                    }}
                    newEntry
                  />
                </div>
              ) : null}
            </aside>
          ) : null}
        </div>
      ) : null}
      {editable && invoice && invoice.status !== "cancelled" && !newEntry ? (
        <InvoiceDiscountForm invoice={invoice} onSaved={refresh} />
      ) : null}
      {!newEntry || !editable ? invoiceLines : null}
      {invoice ? (
        <div className="grid gap-6 md:grid-cols-2">
          <section className="space-y-3">
            <h2 className="text-lg font-semibold">Payment history</h2>
            <p className="text-sm text-muted-foreground">
              Gross{" "}
              {formatRupees(
                invoice.lines.reduce((sum, line) => sum + lineAmount(line.quantity, line.rate), 0),
              )}{" "}
              · Discount {formatRupees(invoice.lines.reduce((sum, line) => sum + line.discount, 0))}{" "}
              · Balance {formatRupees(invoice.balance)}
            </p>
            {invoice.payments.map((payment) => (
              <div
                key={payment.id}
                className="flex flex-wrap items-center justify-between gap-2 text-sm"
              >
                <p>
                  {payment.mode === "PENDING"
                    ? `Pending until ${slashDate(payment.paidOn)}`
                    : payment.paidOn}{" "}
                  · {paymentLabel(payment.mode)} · {formatRupees(payment.amount)}
                  {payment.showroom ? ` · ${payment.showroom}` : ""}
                </p>
                {editable &&
                invoice.status !== "cancelled" &&
                (payment.mode === "PENDING" || payment.paidOn === shopToday()) ? (
                  <RemovePayment invoiceId={invoice.id} paymentId={payment.id} onSaved={refresh} />
                ) : null}
              </div>
            ))}
            {invoice.payments.length === 0 ? (
              <p className="text-sm text-muted-foreground">No payments or pending promises yet.</p>
            ) : null}
          </section>
          {canCancel ? (
            <section id="invoice-cancel" className="scroll-mt-16" aria-label="Cancel invoice">
              <CancelForm invoice={invoice} onSaved={refresh} onRemoved={onBack} />
            </section>
          ) : null}
        </div>
      ) : null}
      {priceEdit && (
        <Dialog open onOpenChange={(open) => { if (!open) setPriceEdit(null); }}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>Edit {priceEdit.inventoryNo}</DialogTitle>
              <DialogDescription>Change the rate or discount for this item. Quantity stays the same.</DialogDescription>
            </DialogHeader>
            <InvoiceLinePriceForm
              invoiceId={id}
              line={priceEdit}
              onSaved={() => {
                setPriceEdit(null);
                refresh();
                void queryClient.invalidateQueries({ queryKey: ["invoice-preview"] });
              }}
            />
          </DialogContent>
        </Dialog>
      )}
      {replacement && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !replacementPending) setReplacement(null);
          }}
        >
          <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>Replace item {replacement.line.inventoryNo}</DialogTitle>
              <DialogDescription>
                The original item goes back into stock when the replacement is saved.
              </DialogDescription>
            </DialogHeader>
            <LineForm
              invoiceId={id}
              replacement={replacement}
              newEntry={false}
              onPendingChange={setReplacementPending}
              onSaved={() => {
                setReplacement(null);
                refresh();
                void queryClient.invalidateQueries({ queryKey: ["invoice-preview"] });
              }}
            />
          </DialogContent>
        </Dialog>
      )}
      {invoice ? (
        <Dialog
          open={receiptOpen}
          onOpenChange={(open) => (open ? setReceiptOpen(true) : closeReceipt())}
        >
          <DialogContent className="flex max-h-[92vh] w-[min(96vw,38rem)] flex-col">
            <DialogHeader>
              <DialogTitle>Bill {invoice.billNo} preview</DialogTitle>
              <DialogDescription>
                Review the receipt, then choose Print to send it to your printer.
              </DialogDescription>
            </DialogHeader>
            <iframe
              ref={receiptFrame}
              title={`Bill ${invoice.billNo} receipt preview`}
              className="min-h-[55vh] w-full flex-1 rounded-md border bg-white"
              srcDoc={salesBillDocument(invoice)}
            />
            <DialogFooter>
              <Button variant="outline" className="rounded-full" onClick={closeReceipt}>
                Close
              </Button>
              <Button
                className="rounded-full"
                onClick={() => printHtmlInSameTab(salesBillDocument(invoice))}
              >
                Print / Save PDF
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
      {invoice && requiresEditConfirmation ? (
        <TypeToConfirmDialog
          open
          title={`Confirm editing bill ${invoice.billNo}`}
          description="This bill has already been issued. Type lc to continue editing it. The bill and its return history stay recorded."
          confirmLabel="Continue editing"
          onCancel={onBack}
          onConfirm={() => setEditConfirmed(true)}
        />
      ) : null}
    </div>
  );
}

function ReopenHistoricalBill({ invoice, onSaved }: { invoice: InvoiceDetail; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const reopen = useMutation({
    mutationFn: () => apiFetch(`/api/invoices/${invoice.id}/historical-paid/reopen`, {
      method: "POST", body: JSON.stringify({ reason }),
    }),
    onSuccess: () => {
      setOpen(false);
      setReason("");
      setConfirmation("");
      toast.success("Bill reopened for review.");
      onSaved();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)}>Reopen bill</Button>
      <Dialog open={open} onOpenChange={(next) => {
        if (reopen.isPending) return;
        setOpen(next);
        if (!next) { setReason(""); setConfirmation(""); }
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Reopen bill {invoice.billNo}</DialogTitle>
            <DialogDescription>
              Restore its outstanding balance after confirming it is due. Enter a reason and type lc to confirm.
            </DialogDescription>
          </DialogHeader>
          <form className="space-y-4" onSubmit={(event) => {
            event.preventDefault();
            if (reason.trim() && confirmation.trim().toLowerCase() === "lc") reopen.mutate();
          }}>
            <Field label="Reason" id="historical-reopen-reason">
              <Input id="historical-reopen-reason" value={reason} maxLength={300} required
                onChange={(event) => setReason(event.target.value)} />
            </Field>
            <Field label="Type lc to confirm" id="historical-reopen-confirm">
              <Input id="historical-reopen-confirm" value={confirmation} autoComplete="off"
                onChange={(event) => setConfirmation(event.target.value)} />
            </Field>
            <DialogFooter>
              <Button type="submit" disabled={reopen.isPending || !reason.trim() || confirmation.trim().toLowerCase() !== "lc"}>
                {reopen.isPending ? "Reopening…" : "Reopen bill"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

function PostedInvoiceTailoring({
  invoice,
  onSaved,
}: {
  invoice: InvoiceDetail;
  onSaved: () => void;
}) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<{
    customerId: string;
    customerName: string;
    idempotencyKey: string;
  } | null>(null);
  const save = useMutation({
    mutationFn: ({ details }: DraftTailoringJob) => {
      if (!draft) throw new Error("Open the tailoring form first.");
      return apiFetch<{ orderId: string }>(`/api/invoices/${invoice.id}/tailoring`, {
        method: "POST",
        body: JSON.stringify({
          customerId: draft.customerId,
          idempotencyKey: draft.idempotencyKey,
          details,
        }),
      });
    },
    onSuccess: () => {
      setDraft(null);
      onSaved();
      for (const key of [
        "invoices-due",
        "stitching-orders",
        "stitching-board",
        "customer-history",
        "customer-measurement-cards",
        "customers",
        "reports",
        "report-analytics",
        "advanced-analytics",
        "store-overview",
        "billable-stitching",
      ]) {
        void client.invalidateQueries({ queryKey: [key] });
      }
      toast.success("Tailoring order added to the invoice.");
    },
  });

  return (
    <div className="mt-4 border-t pt-3">
      <Button
        type="button"
        variant="outline"
        onClick={() => {
          save.reset();
          setDraft({
            customerId: invoice.customerId,
            customerName: invoice.customerName,
            idempotencyKey: crypto.randomUUID(),
          });
        }}
      >
        New tailoring order
      </Button>
      {draft && (
        <CheckoutTailoringDialog
          customer={draft.customerName}
          job={null}
          description={`The tailoring charge will be added to bill ${invoice.billNo}.`}
          saving={save.isPending}
          submitError={save.error?.message}
          onSave={(job) => save.mutate(job)}
          onClose={() => setDraft(null)}
        />
      )}
    </div>
  );
}

function InvoiceLinePriceForm({
  invoiceId,
  line,
  onSaved,
}: {
  invoiceId: string;
  line: InvoiceDetail["lines"][number];
  onSaved: () => void;
}) {
  const [rate, setRate] = useState(String(line.rate));
  const [discount, setDiscount] = useState(String(line.discount));
  const formId = useId();
  useUnsavedWork(formId, rate !== String(line.rate) || discount !== String(line.discount));
  const gross = lineAmount(line.quantity, Number(rate) || 0);
  const valid = rate.trim() !== "" && discount.trim() !== "" &&
    Number.isFinite(Number(rate)) && Number(rate) >= 0 &&
    Number.isFinite(Number(discount)) && Number(discount) >= 0 && Number(discount) <= gross;
  const save = useMutation({
    mutationFn: async () => {
      if (!valid) throw new Error("Enter a valid rate and discount.");
      const details = {
        rate: Number(rate), discount: Number(discount),
        expectedQuantity: line.quantity, expectedRate: line.rate, expectedAmount: line.amount,
      };
      const payload = JSON.stringify({ invoiceId, lineId: line.id, ...details });
      await apiFetch(`/api/invoices/${invoiceId}/lines/${line.id}/price`, {
        method: "POST",
        body: JSON.stringify({ ...details, idempotencyKey: operationId(payload) }),
      });
      completeOperation(payload);
    },
    onSuccess: () => { toast.success("Item price saved."); onSaved(); },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      <p className="text-sm text-muted-foreground">{line.productName} · Quantity {line.quantity}</p>
      <Field label="Rate (₹)" id="edit-line-rate">
        <Input id="edit-line-rate" type="number" min="0" max="9999999" step="0.01"
          value={rate} onChange={(event) => setRate(event.target.value)} required disabled={save.isPending} />
      </Field>
      <Field label="Item discount (₹)" id="edit-line-discount">
        <Input id="edit-line-discount" type="number" min="0" max={gross} step="0.01"
          value={discount} onChange={(event) => setDiscount(event.target.value)} required disabled={save.isPending} />
      </Field>
      <p className="text-sm">Item total {formatRupees(Math.max(0, gross - (Number(discount) || 0)))}</p>
      <Button type="submit" disabled={!valid || save.isPending}>
        {save.isPending ? "Saving…" : "Save price"}
      </Button>
    </form>
  );
}

function InvoiceDiscountForm({
  invoice,
  onSaved,
}: {
  invoice: InvoiceDetail;
  onSaved: () => void;
}) {
  const existingDiscount = Number(
    invoice.lines.reduce((sum, line) => sum + line.discount, 0).toFixed(2),
  );
  const [discount, setDiscount] = useState(String(existingDiscount));
  useEffect(() => setDiscount(String(existingDiscount)), [invoice.id, existingDiscount]);
  const save = useMutation({
    mutationFn: () => {
      const amount = Number(discount);
      if (!Number.isFinite(amount) || amount < 0) throw new Error("Enter a valid discount amount.");
      return apiFetch<{ invoice: InvoiceDetail }>(`/api/invoices/${invoice.id}/discount`, {
        method: "POST",
        body: JSON.stringify({ discount: amount }),
      });
    },
    onSuccess: () => {
      toast.success("Bill discount saved.");
      onSaved();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <form
      className="flex flex-wrap items-end gap-3 rounded-2xl border border-border bg-card p-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Field label="Bill discount (₹)" id="bill-discount">
        <Input
          id="bill-discount"
          type="number"
          min="0"
          step="0.01"
          value={discount}
          onChange={(event) => setDiscount(event.target.value)}
          className="w-40"
          disabled={invoice.lines.length === 0 || save.isPending}
        />
      </Field>
      <Button
        type="submit"
        variant="outline"
        className="rounded-full"
        disabled={invoice.lines.length === 0 || save.isPending}
      >
        {save.isPending ? "Saving…" : "Save discount"}
      </Button>
      <p className="w-full text-sm text-muted-foreground">
        Updates this bill’s total discount across its items. It cannot reduce the total below
        payments already collected.
      </p>
    </form>
  );
}

function ChangeBillCustomer({ invoice, onSaved }: { invoice: InvoiceDetail; onSaved: () => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [customerId, setCustomerId] = useState("");
  const deferred = useDebouncedValue(q.trim());
  const customers = useQuery({
    queryKey: ["customers", "change-bill-customer", deferred],
    enabled: open && deferred.trim().length > 0,
    queryFn: () =>
      apiFetch<{ customers: Customer[]; total: number }>(
        `/api/customers?q=${encodeURIComponent(deferred.trim())}&picker=1`,
      ),
  });
  const matches = (customers.data?.customers ?? []).filter(
    (customer) => !isUnrecordedName(customer.name),
  );
  const save = useMutation({
    mutationFn: () => {
      if (!customerId) throw new Error("Choose a customer first.");
      return apiFetch<{ invoice: InvoiceDetail }>(`/api/invoices/${invoice.id}/customer`, {
        method: "POST",
        body: JSON.stringify({ customerId }),
      });
    },
    onSuccess: () => {
      toast.success("Bill customer updated.");
      setOpen(false);
      setQ("");
      setCustomerId("");
      onSaved();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  if (!open) {
    return (
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="mt-1 h-auto px-0 text-sm"
        onClick={() => setOpen(true)}
      >
        Change customer
      </Button>
    );
  }
  return (
    <div className="mt-3 max-w-xl space-y-3 rounded-2xl border border-border bg-card p-4">
      <Field label="Find customer" id={`change-bill-customer-${invoice.id}`}>
        <Input
          id={`change-bill-customer-${invoice.id}`}
          value={q}
          onChange={(event) => {
            setQ(event.target.value);
            setCustomerId("");
          }}
          placeholder="Name, phone, or book number"
          autoFocus
        />
      </Field>
      <div className="max-h-40 space-y-1 overflow-auto">
        {matches.map((customer) => (
          <button
            key={customer.id}
            type="button"
            className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${customerId === customer.id ? "bg-accent" : "hover:bg-muted"}`}
            onClick={() => setCustomerId(customer.id)}
          >
            {customerMatchLabel(customer)}
          </button>
        ))}
        {q.trim() && customers.data && matches.length === 0 ? (
          <p className="text-sm text-muted-foreground">No matching customer.</p>
        ) : null}
        {customers.data && customers.data.total > customers.data.customers.length ? (
          <p className="text-sm text-muted-foreground">
            Showing {customers.data.customers.length} of {customers.data.total}. Type more to narrow
            the search.
          </p>
        ) : null}
      </div>
      <div className="flex gap-2">
        <Button
          type="button"
          variant="outline"
          className="rounded-full"
          onClick={() => setOpen(false)}
        >
          Close
        </Button>
        <Button
          type="button"
          className="rounded-full"
          disabled={!customerId || save.isPending}
          onClick={() => save.mutate()}
        >
          {save.isPending ? "Saving…" : "Save customer"}
        </Button>
      </div>
    </div>
  );
}

function LineForm({
  invoiceId,
  onSaved,
  newEntry,
  replacement,
  onPendingChange,
}: {
  invoiceId: string;
  onSaved: () => void;
  newEntry: boolean;
  replacement?: { line: InvoiceDetail["lines"][number]; customerId: string };
  onPendingChange?: (pending: boolean) => void;
}) {
  const formId = useId();
  const [inventoryNo, setInventoryNo] = useState("");
  const [lookup, setLookup] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [rateOverride, setRateOverride] = useState<string | null>(null);
  const [discountPercent, setDiscountPercent] = useState("");
  const [extraOff, setExtraOff] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const adding = useRef(false);
  useUnsavedWork(
    formId,
    Boolean(inventoryNo.trim() || rateOverride || discountPercent || extraOff || quantity !== "1"),
  );

  const number = inventoryNo.trim();
  useEffect(() => {
    const handle = window.setTimeout(() => setLookup(number), 300);
    return () => window.clearTimeout(handle);
  }, [number]);

  const preview = useQuery({
    queryKey: ["invoice-preview", lookup],
    enabled: lookup.length > 0,
    queryFn: () =>
      apiFetch<{
        preview: {
          productCode: string;
          groupName: string;
          productName: string;
          unit: string;
          rate: number;
          status: string;
          available: number;
        };
      }>(`/api/invoices/preview?inventoryNo=${encodeURIComponent(lookup)}`),
    retry: false,
  });
  const stock = lookup === number && !preview.isError ? preview.data?.preview : undefined;
  const sameItem = replacement?.line.inventoryNo.toUpperCase() === number.toUpperCase();
  const canAdd = !sameItem && stock?.status === "available" && stock.available > 0;

  const add = useMutation({
    mutationFn: async () => {
      if (!canAdd) throw new Error("Look up an available inventory item first.");
      const amount = Number(quantity);
      const rate = rateOverride?.trim() ? Number(rateOverride) : undefined;
      const percent = discountPercent.trim() ? Number(discountPercent) : 0;
      const extra = extraOff.trim() ? Number(extraOff) : undefined;
      if (!quantity.trim() || !Number.isFinite(amount) || amount <= 0)
        throw new Error("Enter a quantity greater than zero.");
      if (rate !== undefined && (!Number.isFinite(rate) || rate < 0))
        throw new Error("Enter a valid rate.");
      if (!Number.isFinite(percent) || percent < 0 || percent > 100)
        throw new Error("Enter a discount between 0 and 100 percent.");
      if (extra !== undefined && (!Number.isFinite(extra) || extra < 0))
        throw new Error("Enter a valid extra discount.");
      // Leave the rate out unless staff overrides it. The server reads the current catalogue rate.
      // Send zero explicitly so a blank manual discount never applies the group's default.
      const line = {
        inventoryNo: number,
        quantity: amount,
        rate,
        discountPercent: percent,
        extraOff: extra,
      };
      const details = replacement
        ? {
            ...line,
            customerId: replacement.customerId,
            expectedQuantity: replacement.line.quantity,
            expectedAmount: replacement.line.amount,
          }
        : line;
      const path = replacement ? `/lines/${replacement.line.id}/replace` : "/lines";
      const payload = JSON.stringify(
        replacement ? { invoiceId, path, ...details } : { invoiceId, ...line },
      );
      await apiFetch(`/api/invoices/${invoiceId}${path}`, {
        method: "POST",
        body: JSON.stringify({ ...details, idempotencyKey: operationId(payload) }),
      });
      completeOperation(payload);
    },
    onMutate: () => onPendingChange?.(true),
    onSuccess: () => {
      toast.success(replacement ? "Invoice item replaced." : `${number} added.`);
      setInventoryNo("");
      setLookup("");
      setQuantity("1");
      setRateOverride(null);
      setDiscountPercent("");
      setExtraOff("");
      onSaved();
    },
    onError: (error: Error) => toast.error(error.message),
    onSettled: () => {
      adding.current = false;
      onPendingChange?.(false);
      inputRef.current?.focus();
    },
  });

  return (
    <form
      className="grid w-full min-w-0 grid-cols-2 items-end gap-3 sm:grid-cols-3 2xl:grid-cols-6"
      onSubmit={(event) => {
        event.preventDefault();
        if (!canAdd || adding.current) return;
        adding.current = true;
        add.mutate();
      }}
    >
      <Field label="Inventory no." id={`${formId}-line-no`}>
        <Input
          ref={inputRef}
          id={`${formId}-line-no`}
          value={inventoryNo}
          onChange={(event) => {
            setInventoryNo(event.target.value);
            setRateOverride(null);
            setDiscountPercent("");
            setExtraOff("");
            setQuantity("1");
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              setLookup(event.currentTarget.value.trim());
            }
            if (event.key === "Tab" && !event.shiftKey) setLookup(event.currentTarget.value.trim());
          }}
          autoFocus
          autoComplete="off"
          className="w-full min-w-0 font-mono"
          placeholder="Scan or type"
          readOnly={add.isPending}
          required
        />
      </Field>
      <Field
        label={stock?.unit === "MT" ? "Quantity (metres)" : "Quantity"}
        id={`${formId}-line-qty`}
      >
        <Input
          id={`${formId}-line-qty`}
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          inputMode="decimal"
          readOnly={add.isPending}
          required
        />
      </Field>
      <Field label="Rate" id={`${formId}-line-rate`}>
        <Input
          id={`${formId}-line-rate`}
          value={rateOverride ?? (stock ? String(stock.rate) : "")}
          placeholder={stock ? String(stock.rate) : undefined}
          onChange={(event) => setRateOverride(event.target.value)}
          inputMode="decimal"
          readOnly={newEntry || !stock || add.isPending}
        />
      </Field>
      <Field label="Discount %" id={`${formId}-line-discount`}>
        <Input
          id={`${formId}-line-discount`}
          value={discountPercent}
          onChange={(event) => setDiscountPercent(event.target.value)}
          inputMode="decimal"
          placeholder="0"
          readOnly={add.isPending}
        />
      </Field>
      <Field label="Extra off" id={`${formId}-line-extra`}>
        <Input
          id={`${formId}-line-extra`}
          value={extraOff}
          onChange={(event) => setExtraOff(event.target.value)}
          inputMode="decimal"
          placeholder="₹"
          readOnly={add.isPending}
        />
      </Field>
      <Button type="submit" className="w-fit rounded-full" disabled={!canAdd || add.isPending}>
        {add.isPending ? "Saving…" : replacement ? "Save replacement" : "Add"}
      </Button>
      <div className="col-span-full text-sm text-muted-foreground" aria-live="polite">
        {stock ? (
          <p>
            {stock.productCode} · {stock.groupName} · {stock.productName} ·{" "}
            {formatRupees(stock.rate)} ·{" "}
            {canAdd
              ? `${stock.available} ${stock.unit === "MT" ? "m left" : "left"}`
              : sameItem
                ? "Scan a different inventory number"
                : "Unavailable"}
          </p>
        ) : number && (number !== lookup || preview.isPending) ? (
          <p>Looking up inventory…</p>
        ) : preview.error instanceof Error && lookup === number ? (
          <p className="text-destructive">{preview.error.message}</p>
        ) : null}
        <p>
          {replacement
            ? "Scan the replacement inventory number and check its quantity and price."
            : "Scan the inventory number, check the quantity, then choose Add. Enter a discount if needed."}
        </p>
      </div>
    </form>
  );
}

function customerMatchLabel(customer: Customer): string {
  const book = customer.bookNo?.trim();
  const bookNote = book && book !== "0" ? book : "";
  return [customer.name, customer.phone, bookNote].filter(Boolean).join(" · ");
}

function paymentLabel(mode: string | null): string {
  return paymentModeLabel(mode);
}

function monthEndDate(value: string): string {
  const [year = "1970", month = "1"] = value.split("-");
  return new Date(Date.UTC(Number(year), Number(month), 0)).toISOString().slice(0, 10);
}

function ReturnLine({
  line,
  invoiceId,
  onSaved,
  removeFromBill = false,
  recordHistory = true,
}: {
  line: { id: string; inventoryNo: string; quantity: number };
  invoiceId: string;
  onSaved: () => void;
  removeFromBill?: boolean;
  recordHistory?: boolean;
}) {
  const [qty, setQty] = useState(String(line.quantity));
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [pendingQuantity, setPendingQuantity] = useState<number | null>(null);
  const whole = removeFromBill || line.quantity <= 1;
  const historyNote = recordHistory ? " The return will remain in history." : "";

  function confirmReturn() {
    if (pendingQuantity === null) return;
    const quantity = pendingQuantity;
    setConfirmOpen(false);
    setPendingQuantity(null);
    const payload = JSON.stringify({ invoiceId, lineId: line.id, quantity });
    void apiFetch(`/api/invoices/${invoiceId}/lines/${line.id}/return`, {
      method: "POST",
      body: JSON.stringify({ quantity, idempotencyKey: operationId(payload) }),
    })
      .then(() => {
        completeOperation(payload);
        toast.success(
          quantity >= line.quantity
            ? `${line.inventoryNo} is back on the shelf.`
            : `${line.inventoryNo} updated.`,
        );
        onSaved();
      })
      .catch((reason: Error) => toast.error(reason.message));
  }

  return (
    <>
      <div className="flex items-center justify-end gap-2">
        {whole ? null : (
          <Input
            value={qty}
            onChange={(event) => setQty(event.target.value)}
            className="h-8 w-16"
            aria-label={`Quantity of ${line.inventoryNo} to return`}
          />
        )}
        <Button
          variant="outline"
          size="sm"
          className="rounded-full"
          onClick={() => {
            const quantity = whole ? line.quantity : Number(qty);
            if (!Number.isFinite(quantity) || quantity <= 0) {
              toast.error("Enter a quantity to return.");
              return;
            }
            setPendingQuantity(quantity);
            setConfirmOpen(true);
          }}
        >
          {removeFromBill ? "Remove" : "Return"}
        </Button>
      </div>
      <TypeToConfirmDialog
        open={confirmOpen}
        title={removeFromBill ? "Confirm item removal" : "Confirm item return"}
        description={
          removeFromBill
            ? `${line.inventoryNo} will be taken off the bill and restored to stock.${historyNote} Type lc to confirm.`
            : `${pendingQuantity ?? "This quantity"} of ${line.inventoryNo} will be returned to stock.${historyNote} Type lc to confirm.`
        }
        confirmLabel={removeFromBill ? "Confirm removal" : "Confirm return"}
        onCancel={() => {
          setConfirmOpen(false);
          setPendingQuantity(null);
        }}
        onConfirm={confirmReturn}
      />
    </>
  );
}

function TypeToConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  onCancel,
  onConfirm,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [value, setValue] = useState("");
  useEffect(() => {
    if (open) setValue("");
  }, [open]);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onCancel();
      }}
    >
      <DialogContent>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (value.trim() === "lc") onConfirm();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-4">
            <Label htmlFor="typed-confirmation">Type lc to confirm</Label>
            <Input
              id="typed-confirmation"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={value.trim() !== "lc"}>
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RemovePayment({
  invoiceId,
  paymentId,
  onSaved,
}: {
  invoiceId: string;
  paymentId: string;
  onSaved: () => void;
}) {
  const [reason, setReason] = useState("");
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="rounded-full"
        onClick={() => setOpen(true)}
      >
        Remove
      </Button>
    );
  }
  return (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!reason.trim()) {
          toast.error("Enter a reason.");
          return;
        }
        if (!window.confirm("Remove this payment? This cannot be undone.")) return;
        void apiFetch(`/api/invoices/${invoiceId}/payments/${paymentId}/remove`, {
          method: "POST",
          body: JSON.stringify({ reason: reason.trim() }),
        })
          .then(() => {
            toast.success("Payment removed.");
            onSaved();
          })
          .catch((error: Error) => toast.error(error.message));
      }}
    >
      <Input
        value={reason}
        onChange={(event) => setReason(event.target.value)}
        placeholder="Reason"
        className="h-8 w-40"
        maxLength={300}
        required
      />
      <Button type="submit" size="sm" className="rounded-full">
        Remove
      </Button>
    </form>
  );
}

function CollectForm({
  invoiceId,
  billNo,
  balance,
  onSaved,
  newEntry = false,
}: {
  invoiceId: string;
  billNo: string;
  balance: number;
  onSaved: () => void;
  newEntry?: boolean;
}) {
  const [amount, setAmount] = useState(String(balance));
  const [paidOn, setPaidOn] = useState(shopToday());
  const [mode, setMode] = useState<(typeof PAYMENT_MODES)[number]>("CASH");
  const [showroom, setShowroom] = useState("");
  function chooseMode(item: (typeof PAYMENT_MODES)[number]) {
    setMode(item);
    if (item === "PENDING") setPaidOn(monthEndDate(shopToday()));
    else if (mode === "PENDING") setPaidOn(shopToday());
  }
  useUnsavedWork(
    "bill-collect",
    amount !== String(balance) ||
      paidOn !== shopToday() ||
      mode !== "CASH" ||
      showroom.trim().length > 0,
  );
  const save = useMutation({
    mutationFn: () => {
      const value = Number(amount);
      if (!Number.isFinite(value)) throw new Error("Enter an amount.");
      const payload = JSON.stringify({ invoiceId, amount: value, paidOn, mode, showroom });
      return apiFetch(`/api/invoices/${invoiceId}/payments`, {
        method: "POST",
        body: JSON.stringify({
          amount: value,
          paidOn,
          mode,
          showroom,
          idempotencyKey: operationId(payload),
        }),
      }).then((result) => {
        completeOperation(payload);
        return result;
      });
    },
    onSuccess: () => {
      setAmount("");
      toast.success(
        mode === "PENDING"
          ? "Pending payment recorded."
          : mode === "SALES RETURN"
            ? "Return credit recorded."
            : "Collection saved.",
      );
      onSaved();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const value = Number(amount);
        const prompt =
          mode === "PENDING"
            ? `Record ${formatRupees(Number.isFinite(value) ? value : 0)} as pending until ${slashDate(paidOn)} on bill ${billNo}?`
            : mode === "SALES RETURN"
              ? `Apply ${formatRupees(value)} return credit to bill ${billNo}?`
              : `Collect ${formatRupees(Number.isFinite(value) ? value : 0)} on bill ${billNo}?`;
        if (!window.confirm(prompt)) return;
        save.mutate();
      }}
    >
      <Field label="Amount" id="collect-amount">
        <Input
          id="collect-amount"
          value={amount}
          onChange={(event) => setAmount(event.target.value)}
          required
        />
      </Field>
      <Field label={mode === "PENDING" ? "Expected payment date" : "Date"} id="collect-date">
        <Input
          id="collect-date"
          type="date"
          value={paidOn}
          onChange={(event) => setPaidOn(event.target.value)}
          required
        />
      </Field>
      <div className="space-y-2">
        <Label htmlFor={newEntry ? "collect-mode" : undefined}>Payment method or pay later</Label>
        {newEntry ? (
          <Select value={mode} onValueChange={(value) => chooseMode(value as typeof mode)}>
            <SelectTrigger id="collect-mode">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PAYMENT_MODES.map((item) => (
                <SelectItem key={item} value={item}>
                  {paymentLabel(item)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <div className="flex flex-wrap gap-2">
            {PAYMENT_MODES.map((item) => (
              <Button
                key={item}
                type="button"
                variant={mode === item ? "default" : "outline"}
                className="rounded-full"
                onClick={() => chooseMode(item)}
              >
                {paymentLabel(item)}
              </Button>
            ))}
          </div>
        )}
      </div>
      <Field label={mode === "PENDING" ? "Note (optional)" : "Note"} id="collect-showroom">
        <Input
          id="collect-showroom"
          value={showroom}
          onChange={(event) => setShowroom(event.target.value)}
          maxLength={80}
        />
      </Field>
      {mode === "SALES RETURN" ? (
        <p className="text-xs text-muted-foreground">
          This credit reduces the balance without recording money received. An item returned on this
          bill already reduces its total. Do not enter it again.
        </p>
      ) : null}
      {mode === "PENDING" ? (
        <p className="text-xs text-muted-foreground">
          This records a due date only. It does not count as money collected or reduce the bill
          balance.
        </p>
      ) : null}
      <Button type="submit" className="rounded-full" disabled={save.isPending}>
        {save.isPending
          ? "Saving…"
          : mode === "PENDING"
            ? "Record pending"
            : mode === "SALES RETURN"
              ? "Apply return credit"
              : newEntry
                ? "Add payment"
                : "Collect"}
      </Button>
    </form>
  );
}

function CancelForm({
  invoice,
  onSaved,
  onRemoved,
}: {
  invoice: InvoiceDetail;
  onSaved: () => void;
  onRemoved: () => void;
}) {
  const [remarks, setRemarks] = useState("");
  useUnsavedWork("bill-cancel", remarks.trim().length > 0);
  const empty = invoice.lines.length === 0 && invoice.payments.length === 0;
  const cancel = useMutation({
    mutationFn: () =>
      apiFetch(`/api/invoices/${invoice.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ remarks }),
      }),
    onSuccess: () => {
      toast.success("Bill cancelled.");
      onSaved();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const discard = useMutation({
    mutationFn: () =>
      apiFetch(`/api/invoices/${invoice.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ remarks: "Empty draft discarded." }),
      }),
    onSuccess: () => {
      toast.success("Empty bill discarded.");
      onRemoved();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Cancel</h2>
      {empty ? (
        <Button
          variant="outline"
          className="rounded-full"
          disabled={discard.isPending}
          onClick={() => {
            if (!window.confirm(`Discard empty bill ${invoice.billNo}? This cannot be undone.`))
              return;
            discard.mutate();
          }}
        >
          {discard.isPending ? "Discarding…" : "Discard empty bill"}
        </Button>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!window.confirm(`Cancel bill ${invoice.billNo}? This cannot be undone.`)) return;
            cancel.mutate();
          }}
        >
          <Field label="Reason" id="cancel-reason">
            <Input
              id="cancel-reason"
              value={remarks}
              onChange={(event) => setRemarks(event.target.value)}
              maxLength={300}
              required
            />
          </Field>
          <Button
            type="submit"
            variant="outline"
            className="rounded-full"
            disabled={cancel.isPending}
          >
            {cancel.isPending ? "Cancelling…" : "Cancel bill"}
          </Button>
        </form>
      )}
    </section>
  );
}

function invoiceWhatsAppUrl(invoice: InvoiceDetail): string {
  const text = [
    "Ladies Collections",
    `Invoice ${invoice.billNo} · ${slashDate(invoice.billedOn)}`,
    ...invoice.lines.map(
      (line) => `${line.productName} × ${line.quantity} · ${formatRupees(line.amount)}`,
    ),
    `Total ${formatRupees(invoice.total)}`,
    `Collected ${formatRupees(invoice.collected)}`,
    ...(invoice.historicallyPaid ? [`Historical paid correction ${formatRupees(invoice.historicalPaidAmount ?? 0)}`] : []),
    ...(invoice.returnCredit ? [`Return credit ${formatRupees(invoice.returnCredit)}`] : []),
    `Balance due ${formatRupees(invoice.balance)}`,
    ...(invoice.refundDue ? [`Refund or credit due ${formatRupees(invoice.refundDue)}`] : []),
  ].join("\n");
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

function salesBillHtml(invoice: InvoiceDetail): string {
  const gross = invoice.lines.reduce((sum, line) => sum + lineAmount(line.quantity, line.rate), 0);
  const discount = invoice.lines.reduce((sum, line) => sum + line.discount, 0);
  const credit = (invoice.returnCredit
    ? slipRow("RETURN CREDIT", plainAmount(invoice.returnCredit))
    : "") + (invoice.historicallyPaid
      ? slipRow("HISTORICAL PAID CORRECTION", plainAmount(invoice.historicalPaidAmount ?? 0))
      : "");
  const refund = invoice.refundDue
    ? slipRow("REFUND OR CREDIT DUE", plainAmount(invoice.refundDue))
    : "";
  const lines = invoice.lines
    .map((line, index) => {
      const details = line.tailoring;
      const notes = [
        line.stitchingOrderId ? `Order ${line.inventoryNo}` : "",
        details?.wearer ? `For ${details.wearer}` : "",
        details?.size ? `Size ${details.size}` : "",
        details?.deliveryOn ? `Due ${legacyDate(details.deliveryOn)}` : "",
        details?.design ?? "",
      ]
        .filter(Boolean)
        .join(" · ");
      return `<tr><td><h4>${index + 1}</h4></td><td><h4>${escapePrint(line.productName)}</h4>${notes ? `<div class="receipt-item-details">${escapePrint(notes)}</div>` : ""}</td><td><h4>${plainAmount(line.amount)}</h4></td></tr>`;
    })
    .join("");
  return `<table class="receipt-header"><tbody>${shopHeading()}<tr><th class="center" colspan="2"><h4>SALES BILL</h4></th></tr>${slipRow("BILL NO.", invoice.billNo)}${slipRow("DATE", legacyDate(invoice.billedOn))}${slipRow("NAME", invoice.customerName)}${slipRow("MOBILE NO.", invoice.customerPhone)}</tbody></table><table class="receipt-items"><thead><tr><th><h4>SL.NO.</h4></th><th><h4>PARTICULARS</h4></th><th><h4>AMOUNT</h4></th></tr></thead><tbody>${lines}</tbody></table><table class="receipt-totals"><tbody>${slipRow("GROSS", plainAmount(gross))}${slipRow("DISCOUNT", plainAmount(discount))}${slipRow("NET TOTAL", plainAmount(invoice.total))}${slipRow("COLLECTED", plainAmount(invoice.collected))}${credit}${slipRow("BALANCE", plainAmount(invoice.balance))}${refund}</tbody></table><table class="receipt-footer"><tbody><tr><th><h4>NOTE : <br>1. Any complaint for goods should be made within 3 days.<br>2. We are not responsible for any damage or colour fades.</h4></th></tr></tbody></table>`;
}

function salesBillDocument(invoice: InvoiceDetail): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Bill ${escapePrint(invoice.billNo)}</title><style>
    * { box-sizing: border-box; } html, body { margin: 0; padding: 0; color: #000; font-family: Arial, sans-serif; }
    body { width: 100%; max-width: 190mm; margin: 0 auto; padding: 0; font-size: 9.5pt; font-weight: 600; }
    table { width: 100%; border: 0; border-collapse: collapse; margin: 0 0 2mm; table-layout: fixed; break-inside: auto; }
    th, td { border: 0; padding: 1.2mm 1.8mm; text-align: left; vertical-align: top; overflow-wrap: anywhere; color: #000; }
    th { background: transparent; font-weight: 600; }
    .center { text-align: center; } h3 { margin: 1mm 0; font-size: 13pt; font-weight: 600; } h4 { margin: 0.5mm 0; font-size: 8.5pt; line-height: 1.1; font-weight: 600; color: #000; }
    .receipt-header, .receipt-totals, .receipt-footer, .receipt-items tr { break-inside: avoid; page-break-inside: avoid; }
    .receipt-items thead { display: table-header-group; }
    .receipt-item-details { font-size: 8pt; line-height: 1.25; color: #000; }
    @page { size: A4 portrait; margin: 6mm; }
    @media print { html, body { color: #000 !important; } body { width: 100%; max-width: none; padding: 0; font-weight: 600; } th, td { padding: 1mm 1.5mm; } }
  </style></head><body>${salesBillHtml(invoice)}</body></html>`;
}

function UnrecordedBills({ onOpen }: { onOpen: (id: string) => void }) {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(1);
  const [billId, setBillId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const deferred = useDeferredValue(q);
  const [customerId, setCustomerId] = useState("");
  const bills = useQuery({
    queryKey: ["invoices-unrecorded", page],
    queryFn: () =>
      apiFetch<{ invoices: InvoiceSummary[]; total: number }>(
        `/api/invoices/unrecorded?page=${page}`,
      ),
  });
  const customers = useQuery({
    queryKey: ["customers", "attach", deferred],
    enabled: deferred.trim().length > 0,
    queryFn: () =>
      apiFetch<{ customers: Customer[]; total: number }>(
        `/api/customers?q=${encodeURIComponent(deferred.trim())}&picker=1`,
      ),
  });
  const attach = useMutation({
    mutationFn: () => {
      if (!billId || !customerId) throw new Error("Choose the bill and a customer.");
      return apiFetch<{ invoice: InvoiceDetail }>(`/api/invoices/${billId}/customer`, {
        method: "POST",
        body: JSON.stringify({ customerId }),
      });
    },
    onSuccess: () => {
      toast.success("Customer attached.");
      setBillId(null);
      setCustomerId("");
      setQ("");
      void queryClient.invalidateQueries({ queryKey: ["invoices-unrecorded"] });
      void queryClient.invalidateQueries({ queryKey: ["invoices"] });
      void queryClient.invalidateQueries({ queryKey: ["invoices-due"] });
      void queryClient.invalidateQueries({ queryKey: ["customer"] });
      void queryClient.invalidateQueries({ queryKey: ["customer-history"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const rows = bills.data?.invoices ?? [];
  const chosen = rows.find((row) => row.id === billId);
  const matches = (customers.data?.customers ?? []).filter(
    (customer) => !isUnrecordedName(customer.name),
  );
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        These bills are on NOT RECORDED. Attach the real customer, or a named walk-in. The bill then
        shows in that customer’s history and in Who owes.
      </p>
      <ExportExcelButton
        filename="not-recorded"
        load={async () => {
          const data = await apiFetch<{ invoices: InvoiceSummary[] }>(
            "/api/invoices/unrecorded?export=1",
          );
          return [
            {
              name: "Not recorded",
              columns: [
                "Bill no.",
                "Date",
                "Net",
                "Collected",
                "Return credit",
                "Balance",
                "Refund or credit due",
                "Status",
              ],
              rows: data.invoices.map((bill) => [
                bill.billNo,
                bill.billedOn,
                bill.total,
                bill.collected,
                bill.returnCredit,
                bill.balance,
                bill.refundDue,
                billStatusLabel(bill.status),
              ]),
            },
          ];
        }}
      />
      {bills.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {bills.error instanceof Error ? (
        <p className="text-sm text-destructive">{bills.error.message}</p>
      ) : null}
      {!bills.isLoading && rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No bills are waiting for a customer.</p>
      ) : null}
      {rows.length > 0 ? (
        <div className="rounded-2xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Bill no.</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Net</TableHead>
                <TableHead>Balance</TableHead>
                <TableHead>Status</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((invoice) => (
                <TableRow key={invoice.id}>
                  <TableCell className="font-medium">{invoice.billNo}</TableCell>
                  <TableCell>{invoice.billedOn}</TableCell>
                  <TableCell>{formatRupees(invoice.total)}</TableCell>
                  <TableCell>{formatRupees(invoice.balance)}</TableCell>
                  <TableCell>{billStatusLabel(invoice.status)}</TableCell>
                  <TableCell className="space-x-2 text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      onClick={() => onOpen(invoice.id)}
                    >
                      Open
                    </Button>
                    <Button
                      variant={billId === invoice.id ? "default" : "outline"}
                      size="sm"
                      className="rounded-full"
                      onClick={() => {
                        setBillId(invoice.id);
                        setCustomerId("");
                      }}
                    >
                      Attach
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      <ListFooter page={page} total={bills.data?.total ?? 0} shown={rows.length} onPage={setPage} />
      {chosen ? (
        <form
          className="space-y-3 rounded-2xl border border-border bg-card p-4"
          onSubmit={(event) => {
            event.preventDefault();
            attach.mutate();
          }}
        >
          <p className="text-sm font-medium">Attach bill {chosen.billNo}</p>
          <Field label="Find customer" id="attach-customer">
            <Input
              id="attach-customer"
              value={q}
              onChange={(event) => setQ(event.target.value)}
              placeholder="Name, phone or book no."
            />
          </Field>
          <div className="max-h-48 space-y-1 overflow-auto">
            {matches.map((customer) => (
              <button
                key={customer.id}
                type="button"
                className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${customerId === customer.id ? "bg-accent" : "hover:bg-muted"}`}
                onClick={() => setCustomerId(customer.id)}
              >
                {customerMatchLabel(customer)}
              </button>
            ))}
          </div>
          <Button type="submit" className="rounded-full" disabled={attach.isPending || !customerId}>
            {attach.isPending ? "Attaching…" : "Attach customer"}
          </Button>
        </form>
      ) : null}
    </div>
  );
}

function DueList({
  onOpen,
  initialBooks,
}: {
  onOpen: (id: string) => void;
  initialBooks: "new" | "old";
}) {
  const [page, setPage] = useState(1);
  const [books, setBooks] = useState<"new" | "old">(initialBooks);
  const due = useQuery({
    queryKey: ["invoices-due", books, page],
    queryFn: () =>
      apiFetch<{ invoices: InvoiceSummary[]; total: number; balance: number }>(
        `/api/invoices/due?books=${books}&page=${page}`,
      ),
  });
  const rows = due.data?.invoices ?? [];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <ExportExcelButton
          filename="unpaid-bills"
          load={async () => {
            const data = await apiFetch<{ invoices: InvoiceSummary[] }>(
              `/api/invoices/due?books=${books}&export=1`,
            );
            return [
              {
                name: "Unpaid",
                columns: [
                  "Bill no.",
                  "Date",
                  "Customer",
                  "Net",
                  "Collected",
                  "Return credit",
                  "Balance",
                  "Refund or credit due",
                  "Status",
                ],
                rows: data.invoices.map((bill) => [
                  bill.billNo,
                  bill.billedOn,
                  bill.customerName,
                  bill.total,
                  bill.collected,
                  bill.returnCredit,
                  bill.balance,
                  bill.refundDue,
                  billStatusLabel(bill.status),
                ]),
              },
            ];
          }}
        />
        <Select
          value={books}
          onValueChange={(value) => {
            setBooks(value === "old" ? "old" : "new");
            setPage(1);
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
        <p className="text-sm text-muted-foreground">
          {books === "old"
            ? "Old book — copied balances. Every bill dated before 26 Oct 2026 that still has a balance is here. Recording a payment on one bill leaves the others as they are. The live book is the other choice. Do not add the two lists together."
            : "Live book. Every bill from 26 Oct 2026 that still has a balance is here. Old book — copied balances is the other choice. Do not add the two lists together."}
        </p>
      </div>
      {due.data ? (
        <p className="text-sm text-muted-foreground">
          Total balance {formatRupees(due.data.balance)} across{" "}
          {due.data.total.toLocaleString("en-IN")} bills.
        </p>
      ) : null}
      {due.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {due.error instanceof Error ? (
        <p className="text-sm text-destructive">{due.error.message}</p>
      ) : null}
      {!due.isLoading && rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing is owing.</p>
      ) : null}
      {rows.length > 0 ? (
        <div className="rounded-2xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Bill no.</TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead>Total</TableHead>
                <TableHead>Balance</TableHead>
                <TableHead>Status</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((invoice) => (
                <TableRow key={invoice.id}>
                  <TableCell className="font-medium">{invoice.billNo}</TableCell>
                  <TableCell>{invoice.billedOn}</TableCell>
                  <TableCell>{invoice.customerName}</TableCell>
                  <TableCell>{formatRupees(invoice.total)}</TableCell>
                  <TableCell>{formatRupees(invoice.balance)}</TableCell>
                  <TableCell>{billStatusLabel(invoice.status)}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      onClick={() => onOpen(invoice.id)}
                    >
                      Open
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
      <ListFooter page={page} total={due.data?.total ?? 0} shown={rows.length} onPage={setPage} />
    </div>
  );
}

function PendingPromises({ onOpen }: { onOpen: (id: string) => void }) {
  const pending = useQuery({
    queryKey: ["invoice-pending-promises"],
    queryFn: () =>
      apiFetch<{
        promises: {
          id: string;
          invoiceId: string;
          billNo: string;
          customerId: string;
          customerName: string;
          dueOn: string;
          amount: number;
          balance: number;
          note: string | null;
        }[];
      }>("/api/invoices/pending"),
  });
  const rows = pending.data?.promises ?? [];
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Amounts customers have promised to pay later. These remain outstanding until an actual
        collection is recorded.
      </p>
      <ExportExcelButton
        filename="pending-payments"
        load={async () => {
          const data = await apiFetch<{ promises: typeof rows }>("/api/invoices/pending");
          return [
            {
              name: "Pending payments",
              columns: [
                "Due date",
                "Bill no.",
                "Customer",
                "Pending amount",
                "Bill balance",
                "Note",
              ],
              rows: data.promises.map((row) => [
                row.dueOn,
                row.billNo,
                row.customerName,
                row.amount,
                row.balance,
                row.note ?? "",
              ]),
            },
          ];
        }}
      />
      {pending.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {pending.error instanceof Error ? (
        <p className="text-sm text-destructive">{pending.error.message}</p>
      ) : null}
      {!pending.isLoading && rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No pending payment promises.</p>
      ) : null}
      {rows.length > 0 ? (
        <div className="rounded-2xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Due date</TableHead>
                <TableHead>Bill no.</TableHead>
                <TableHead>Customer</TableHead>
                <TableHead>Pending amount</TableHead>
                <TableHead>Bill balance</TableHead>
                <TableHead>Note</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="whitespace-nowrap">{slashDate(row.dueOn)}</TableCell>
                  <TableCell>{row.billNo}</TableCell>
                  <TableCell>
                    <Link
                      to="/admin/customers/$customerId"
                      params={{ customerId: row.customerId }}
                      className="hover:underline"
                    >
                      {row.customerName}
                    </Link>
                  </TableCell>
                  <TableCell>{formatRupees(row.amount)}</TableCell>
                  <TableCell>{formatRupees(row.balance)}</TableCell>
                  <TableCell>{row.note || "—"}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      onClick={() => onOpen(row.invoiceId)}
                    >
                      Open bill
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </div>
  );
}

function DayClose() {
  const [date, setDate] = useState(shopToday());
  const close = useQuery({
    queryKey: ["day-close", date],
    queryFn: () =>
      apiFetch<{
        date: string;
        bills: number;
        billed: number;
        collected: number;
        returnCredit: number;
        refundDue: number;
        due: number;
        pending: number;
        unpaid: number;
        modes: { mode: string; amount: number }[];
      }>(`/api/invoices/close?date=${date}`),
  });
  const day = close.data;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Date" id="close-date">
          <Input
            id="close-date"
            type="date"
            value={date}
            onChange={(event) => setDate(event.target.value)}
            className="w-40"
          />
        </Field>
        {day ? (
          <ExportExcelButton
            filename={`day-close-${day.date}`}
            load={async () => [
              {
                name: "Day close",
                columns: [
                  "Date",
                  "Bills",
                  "Billed",
                  "Collected",
                  "Return credit",
                  "Refund or credit due",
                  "Still due",
                  "Unpaid bills",
                  "Pending promised",
                  ...PAYMENT_MODES.filter(isCollection).map(paymentModeLabel),
                ],
                rows: [
                  [
                    day.date,
                    day.bills,
                    day.billed,
                    day.collected,
                    day.returnCredit,
                    day.refundDue,
                    day.due,
                    day.unpaid,
                    day.pending,
                    ...PAYMENT_MODES.filter(isCollection).map(
                      (mode) => day.modes.find((item) => item.mode === mode)?.amount ?? 0,
                    ),
                  ],
                ],
              },
            ]}
          />
        ) : null}
      </div>
      {close.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {close.error instanceof Error ? (
        <p className="text-sm text-destructive">{close.error.message}</p>
      ) : null}
      {day ? (
        <div className="grid gap-4 md:grid-cols-3">
          <CloseCard label="Billed" value={formatRupees(day.billed)} note={`${day.bills} bills`} />
          <CloseCard
            label="Collected today"
            value={formatRupees(day.collected)}
            note="Money that came in, including older bills"
          />
          <CloseCard
            label="Still due on these bills"
            value={formatRupees(day.due)}
            note={`${day.unpaid} unpaid`}
          />
          <CloseCard
            label="Pending promises due"
            value={formatRupees(day.pending)}
            note="Due on the selected date; not counted as collected"
          />
          <CloseCard
            label="Return credits"
            value={formatRupees(day.returnCredit)}
            note="Applied today to reduce bill balances"
          />
          <CloseCard
            label="Refund or credit due"
            value={formatRupees(day.refundDue)}
            note="Overpaid on bills dated this day"
          />
          {day.modes.map((mode) => (
            <CloseCard
              key={mode.mode}
              label={paymentModeLabel(mode.mode)}
              value={formatRupees(mode.amount)}
              note="Collected today"
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

function CloseCard({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-5">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-2 text-2xl font-semibold tabular-nums">{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{note}</p>
    </div>
  );
}

function query(input: {
  q: string;
  from: string;
  to: string;
  page?: number;
  pay?: BillPay;
  sort?: BillSort;
  dir?: "asc" | "desc";
  export?: boolean;
}): string {
  const params = new URLSearchParams();
  if (input.q.trim()) params.set("q", input.q.trim());
  if (input.from) params.set("from", input.from);
  if (input.to) params.set("to", input.to);
  if (input.pay && input.pay !== "all") params.set("pay", input.pay);
  if (input.sort) params.set("sort", input.sort);
  if (input.dir) params.set("dir", input.dir);
  if (input.page) params.set("page", String(input.page));
  if (input.export) params.set("export", "1");
  const text = params.toString();
  return text ? `?${text}` : "";
}

function SortHead({
  label,
  column,
  sort,
  direction,
  onSort,
}: {
  label: string;
  column: BillSort;
  sort: BillSort;
  direction: "asc" | "desc";
  onSort: (column: BillSort) => void;
}) {
  const active = sort === column;
  return (
    <TableHead aria-sort={active ? (direction === "asc" ? "ascending" : "descending") : "none"}>
      <button
        type="button"
        className="inline-flex items-center gap-1 font-medium"
        onClick={() => onSort(column)}
      >
        {label}
        {active ? <span aria-hidden="true">{direction === "asc" ? "↑" : "↓"}</span> : null}
      </button>
    </TableHead>
  );
}

function slashDate(value: string): string {
  const [year, month, day] = value.slice(0, 10).split("-");
  return day && month && year ? `${day}-${month}-${year}` : value;
}

function localToday(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
  return local.toISOString().slice(0, 10);
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
