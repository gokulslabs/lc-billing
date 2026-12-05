import { useDeferredValue, useEffect, useRef, useState, type ReactNode } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import { completeOperation, operationId } from "@/lib/operation-id";
import { isUnrecordedName, type Customer } from "@/lib/customers";
import { formatRupees } from "@/lib/products";
import type { InvoiceDetail, InvoiceItem, InvoiceSummary } from "@/lib/sales";
import {
  billStatusLabel,
  newInvoiceUrl,
  lineAmount,
  PAYMENT_MODES,
  paymentModeLabel,
  shopToday,
  type BillPay,
  type BillSort,
} from "@/lib/sales";
import { useUnsavedWork } from "@/hooks/use-unsaved-work";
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
  component: SalesPage,
});

const invoiceWorkspace = "grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(18rem,24rem)]";

function SalesPage() {
  const search = typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null;
  const opening = search?.get("view") ?? null;
  const books = search?.get("books") === "old" ? "old" : "new";
  const [billId, setBillId] = useState<string | null>(search?.get("bill") ?? null);
  const [newEntry, setNewEntry] = useState(opening === "new");
  const [list, setList] = useState(opening !== "new");
  function openBill(id: string, entry = false) {
    if (entry) window.history.replaceState(window.history.state, "", newInvoiceUrl(id));
    setNewEntry(entry);
    setBillId(id);
  }
  if (billId || !list) {
    return (
      <BillScreen
        id={billId}
        newEntry={!billId || newEntry}
        onCreated={(id) => openBill(id, true)}
        onBack={() => {
          setBillId(null);
          setList(true);
          if (window.location.search.includes("bill=") || opening === "new")
            window.history.replaceState(window.history.state, "", "/admin/sales");
        }}
      />
    );
  }
  return (
    <SalesHome
      onOpen={openBill}
      onNew={() => setList(false)}
      startTab={
        opening === "due"
          ? "due"
          : opening === "pending"
            ? "pending"
            : opening === "close"
              ? "close"
              : "bills"
      }
      books={books}
    />
  );
}

function SalesHome({
  onOpen,
  onNew,
  startTab,
  books,
}: {
  onOpen: (id: string, newEntry?: boolean) => void;
  onNew: () => void;
  startTab: string;
  books: "new" | "old";
}) {
  const today = shopToday();
  const [q, setQ] = useState("");
  const [billNumber, setBillNumber] = useState("");
  const deferred = useDeferredValue(q);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  function setDateRange(start: string, end = today) {
    setFrom(start);
    setTo(end);
    setPage(1);
  }
  const lastWeek = shopDateOffset(today, -7);
  const yesterday = shopDateOffset(today, -1);
  const lastMonth = previousMonthRange(today);
  const showingToday = from === today && to === today;
  const looking = deferred.trim().length > 0;
  const listFrom = looking ? "2000-01-01" : from;
  const listTo = looking ? today : to;
  const [pay, setPay] = useState<BillPay>("all");
  const [sort, setSort] = useState<BillSort>("date");
  const [direction, setDirection] = useState<"asc" | "desc">("desc");
  const [page, setPage] = useState(1);
  const bills = useQuery({
    queryKey: ["invoices", deferred, listFrom, listTo, pay, sort, direction, page],
    queryFn: () =>
      apiFetch<{ invoices: InvoiceSummary[]; total: number }>(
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
    queryFn: () =>
      apiFetch<{ items: InvoiceItem[]; total: number }>(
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
      lines: [`From date : ${legacyDate(listFrom)}`, `To date : ${legacyDate(listTo)}`],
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
        "Balance",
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
        bill.balance,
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
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-8 p-6 md:p-10">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <Button className="rounded-full" onClick={onNew}>
              New bill
            </Button>
            <Button
              variant="outline"
              className="rounded-full"
              onClick={() => {
                setFrom(showingToday ? "2000-01-01" : today);
                setTo(today);
                setPage(1);
              }}
            >
              {showingToday ? "All bills" : "Today"}
            </Button>
          </div>
          <h1 className="mt-4 text-4xl font-semibold">Invoices</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {looking
              ? "Search checks every date. Use New bill to choose a customer and start a sale."
              : showingToday
                ? "Today's bills. Search a name, phone, book, or bill number."
                : "Bills in these dates. Today returns to this morning."}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-end gap-4">
        <div className="w-full max-w-sm space-y-1">
          <Label htmlFor="sales-search">Search bills</Label>
          <Input
            id="sales-search"
            value={q}
            onChange={(event) => {
              setQ(event.target.value);
              setPage(1);
            }}
            placeholder="Customer name, phone, book or bill number"
            className="h-12 text-base"
            autoFocus
          />
        </div>
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (billNumber.trim() && !openExact.isPending) openExact.mutate(billNumber.trim());
          }}
        >
          <div className="space-y-1">
            <Label htmlFor="exact-bill-number">Find by bill number</Label>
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
            {openExact.isPending ? "Looking up…" : "Open bill"}
          </Button>
        </form>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant={from === yesterday && to === yesterday ? "default" : "outline"}
          className="rounded-full"
          onClick={() => setDateRange(yesterday, yesterday)}
        >
          Yesterday
        </Button>
        <Button
          type="button"
          variant={from === lastWeek && to === today ? "default" : "outline"}
          className="rounded-full"
          onClick={() => setDateRange(lastWeek)}
        >
          Last 7 days
        </Button>
        <Button
          type="button"
          variant={from === lastMonth.from && to === lastMonth.to ? "default" : "outline"}
          className="rounded-full"
          onClick={() => setDateRange(lastMonth.from, lastMonth.to)}
        >
          Last month
        </Button>
        <Input
          type="date"
          value={from}
          onChange={(event) => {
            setFrom(event.target.value);
            setPage(1);
          }}
          aria-label="From date"
          className="w-40"
        />
        <Input
          type="date"
          value={to}
          onChange={(event) => {
            setTo(event.target.value);
            setPage(1);
          }}
          aria-label="To date"
          className="w-40"
        />
        <Select
          value={pay}
          onValueChange={(value) => {
            const next = value as BillPay;
            setPay(next);
            setPage(1);
            if (next === "unpaid") {
              setSort("balance");
              setDirection("desc");
            }
          }}
        >
          <SelectTrigger className="w-40" aria-label="Payment">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All bills</SelectItem>
            <SelectItem value="unpaid">Not paid</SelectItem>
            <SelectItem value="paid">Paid in full</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <Tabs defaultValue={startTab}>
        <TabsList className="h-auto w-full justify-start overflow-x-auto sm:w-auto sm:max-w-full">
          <TabsTrigger value="bills">Bills</TabsTrigger>
          <TabsTrigger value="items">Items</TabsTrigger>
          <TabsTrigger value="due">Who owes</TabsTrigger>
          <TabsTrigger value="pending">Pending</TabsTrigger>
          <TabsTrigger value="unrecorded">Not recorded</TabsTrigger>
          <TabsTrigger value="close">Day close</TabsTrigger>
        </TabsList>
        <TabsContent value="bills" className="space-y-4">
          <div className="flex flex-wrap gap-2">
            <ExportExcelButton
              filename="bills"
              load={async () => [{ name: "Bills", ...(await loadBillsExport()) }]}
            />
            <PrintTableButton title="Invoice List (Date)" load={loadBillsPrint} />
          </div>
          {bills.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
          {bills.error instanceof Error ? (
            <p className="text-sm text-destructive">{bills.error.message}</p>
          ) : null}
          {!bills.isLoading && rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              {looking
                ? "No bills for this search."
                : showingToday
                  ? "No bills today."
                  : "No bills in these dates."}
            </p>
          ) : null}
          {rows.length > 0 ? (
            <div className="rounded-2xl border border-border bg-card">
              <Table>
                <TableHeader>
                  <TableRow>
                    <SortHead
                      label="Bill no."
                      column="bill"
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
                    <SortHead
                      label="Customer"
                      column="customer"
                      sort={sort}
                      direction={direction}
                      onSort={chooseSort}
                    />
                    <SortHead
                      label="Gross"
                      column="gross"
                      sort={sort}
                      direction={direction}
                      onSort={chooseSort}
                    />
                    <SortHead
                      label="Discount"
                      column="discount"
                      sort={sort}
                      direction={direction}
                      onSort={chooseSort}
                    />
                    <SortHead
                      label="Net"
                      column="net"
                      sort={sort}
                      direction={direction}
                      onSort={chooseSort}
                    />
                    <SortHead
                      label="Collected"
                      column="collected"
                      sort={sort}
                      direction={direction}
                      onSort={chooseSort}
                    />
                    <SortHead
                      label="Balance"
                      column="balance"
                      sort={sort}
                      direction={direction}
                      onSort={chooseSort}
                    />
                    <TableHead>Status</TableHead>
                    <TableHead />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((bill) => (
                    <TableRow key={bill.id}>
                      <TableCell className="font-medium">{bill.billNo}</TableCell>
                      <TableCell className="whitespace-nowrap">
                        {slashDate(bill.billedOn)}
                      </TableCell>
                      <TableCell>
                        <Link
                          to="/admin/customers/$customerId"
                          params={{ customerId: bill.customerId }}
                          className="hover:underline"
                        >
                          {bill.customerName}
                        </Link>
                      </TableCell>
                      <TableCell>{formatRupees(bill.gross)}</TableCell>
                      <TableCell>{formatRupees(bill.discount)}</TableCell>
                      <TableCell>{formatRupees(bill.total)}</TableCell>
                      <TableCell>{formatRupees(bill.collected)}</TableCell>
                      <TableCell>{formatRupees(bill.balance)}</TableCell>
                      <TableCell>{billStatusLabel(bill.status)}</TableCell>
                      <TableCell className="text-right">
                        <Button
                          variant="outline"
                          size="sm"
                          className="rounded-full"
                          onClick={() => onOpen(bill.id)}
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
          <ListFooter
            page={page}
            total={bills.data?.total ?? 0}
            shown={rows.length}
            onPage={setPage}
          />
        </TabsContent>
        <TabsContent value="items" className="space-y-4">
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
  newEntry,
  onCreated,
  onBack,
}: {
  id: string | null;
  newEntry: boolean;
  onCreated: (id: string) => void;
  onBack: () => void;
}) {
  const queryClient = useQueryClient();
  const [receiptOpen, setReceiptOpen] = useState(false);
  const [paymentOpen, setPaymentOpen] = useState(false);
  const [discountOpen, setDiscountOpen] = useState(false);
  const receiptFrame = useRef<HTMLIFrameElement>(null);
  const bill = useQuery({
    queryKey: ["invoice", id],
    enabled: Boolean(id),
    queryFn: () => apiFetch<{ invoice: InvoiceDetail }>(`/api/invoices/${id}`),
  });
  const invoice = bill.data?.invoice;
  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ["invoice", id] });
    void queryClient.invalidateQueries({ queryKey: ["invoices"] });
    void queryClient.invalidateQueries({ queryKey: ["invoice-items"] });
    void queryClient.invalidateQueries({ queryKey: ["inventory"] });
    void queryClient.invalidateQueries({ queryKey: ["invoice-pending-promises"] });
  };

  const invoiceLines = invoice ? (
    <div className="rounded-2xl border border-border bg-card">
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
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {invoice.lines.length === 0 ? (
            <TableRow>
              <TableCell colSpan={newEntry ? 11 : 10} className="text-muted-foreground">
                No lines yet.
              </TableCell>
            </TableRow>
          ) : null}
          {invoice.lines.map((line, index) => (
            <TableRow key={line.id}>
              {newEntry ? <TableCell>{index + 1}</TableCell> : null}
              <TableCell className="font-medium">{line.inventoryNo}</TableCell>
              <TableCell>{line.productCode}</TableCell>
              <TableCell>{line.groupName}</TableCell>
              <TableCell>{line.productName}</TableCell>
              <TableCell>{line.quantity}</TableCell>
              <TableCell>{formatRupees(line.rate)}</TableCell>
              <TableCell>{formatRupees(line.discount)}</TableCell>
              <TableCell className="capitalize">{line.status}</TableCell>
              <TableCell>{formatRupees(line.amount)}</TableCell>
              <TableCell className="text-right">
                {invoice.status !== "cancelled" ? (
                  <ReturnLine
                    line={line}
                    invoiceId={invoice.id}
                    onSaved={refresh}
                    removeFromBill={newEntry && invoice.collected === 0}
                  />
                ) : null}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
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
            {invoice && invoice.status !== "cancelled" ? (
              <ChangeBillCustomer invoice={invoice} onSaved={refresh} />
            ) : null}
          </div>
          <Button variant="outline" className="shrink-0 rounded-full" onClick={onBack}>
            {newEntry ? "Bill list" : "Back"}
          </Button>
        </div>
        {invoice && !newEntry ? (
          <section className="w-full max-w-2xl rounded-2xl border border-primary/30 bg-card p-5 shadow-sm print:hidden md:p-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div>
                <p className="text-base font-semibold text-foreground">Balance due</p>
                <p className="mt-1 font-display text-4xl font-semibold tabular-nums text-foreground">
                  {formatRupees(invoice.balance)}
                </p>
              </div>
              <Button
                variant="outline"
                className="rounded-full"
                onClick={() => setReceiptOpen(true)}
              >
                Print
              </Button>
            </div>
            {invoice.status !== "cancelled" && invoice.balance > 0 ? (
              <CollectForm
                key={`${invoice.id}-${invoice.balance}`}
                invoiceId={invoice.id}
                billNo={invoice.billNo}
                balance={invoice.balance}
                onSaved={refresh}
              />
            ) : null}
          </section>
        ) : null}
      </div>
      {!id ? (
        <div className={invoiceWorkspace}>
          <section className="min-w-0 rounded-xl border bg-card p-4">
            <h2 className="mb-4 font-semibold">Customer</h2>
            <NewBillForm onCreated={onCreated} />
          </section>
          <aside className="rounded-xl border bg-card p-4" aria-label="Invoice summary">
            <h2 className="font-semibold">Summary</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              Select a customer to start scanning items.
            </p>
          </aside>
        </div>
      ) : null}
      {bill.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {bill.error instanceof Error ? (
        <p className="text-sm text-destructive">{bill.error.message}</p>
      ) : null}
      {invoice?.remarks ? (
        <p className="text-sm text-muted-foreground">Reason: {invoice.remarks}</p>
      ) : null}
      {invoice && invoice.status !== "cancelled" ? (
        <div className={newEntry ? invoiceWorkspace : undefined}>
          <div className="min-w-0 space-y-4">
            <section className="rounded-xl border bg-card p-4">
              <h2 className="mb-3 font-semibold">Items</h2>
              <LineForm invoiceId={invoice.id} onSaved={refresh} newEntry={newEntry} />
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
                  <dt>Paid</dt>
                  <dd>{formatRupees(invoice.collected)}</dd>
                </div>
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
      {invoice && invoice.status !== "cancelled" && !newEntry ? (
        <InvoiceDiscountForm invoice={invoice} onSaved={refresh} />
      ) : null}
      {!newEntry ? invoiceLines : null}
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
                {invoice.status !== "cancelled" &&
                (payment.mode === "PENDING" || payment.paidOn === shopToday()) ? (
                  <RemovePayment invoiceId={invoice.id} paymentId={payment.id} onSaved={refresh} />
                ) : null}
              </div>
            ))}
            {invoice.payments.length === 0 ? (
              <p className="text-sm text-muted-foreground">No payments or pending promises yet.</p>
            ) : null}
          </section>
          {invoice.status !== "cancelled" ? (
            <CancelForm invoice={invoice} onSaved={refresh} onRemoved={onBack} />
          ) : null}
        </div>
      ) : null}
      {invoice ? (
        <Dialog open={receiptOpen} onOpenChange={setReceiptOpen}>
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
              <Button
                variant="outline"
                className="rounded-full"
                onClick={() => setReceiptOpen(false)}
              >
                Close
              </Button>
              <Button
                className="rounded-full"
                onClick={() => printHtmlInSameTab(salesBillDocument(invoice))}
              >
                Print bill
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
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
  const deferred = useDeferredValue(q);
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
}: {
  invoiceId: string;
  onSaved: () => void;
  newEntry: boolean;
}) {
  const [inventoryNo, setInventoryNo] = useState("");
  const [lookup, setLookup] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [rateOverride, setRateOverride] = useState<string | null>(null);
  const [discountPercent, setDiscountPercent] = useState("");
  const [extraOff, setExtraOff] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const adding = useRef(false);
  useUnsavedWork(
    "bill-line",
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
  const canAdd = stock?.status === "available" && stock.available > 0;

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
      const payload = JSON.stringify({ invoiceId, ...line });
      await apiFetch(`/api/invoices/${invoiceId}/lines`, {
        method: "POST",
        body: JSON.stringify({ ...line, idempotencyKey: operationId(payload) }),
      });
      completeOperation(payload);
    },
    onSuccess: () => {
      toast.success(`${number} added.`);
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
      <Field label="Inventory no." id="line-no">
        <Input
          ref={inputRef}
          id="line-no"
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
      <Field label={stock?.unit === "MT" ? "Quantity (metres)" : "Quantity"} id="line-qty">
        <Input
          id="line-qty"
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          inputMode="decimal"
          readOnly={add.isPending}
          required
        />
      </Field>
      <Field label="Rate" id="line-rate">
        <Input
          id="line-rate"
          value={rateOverride ?? (stock ? String(stock.rate) : "")}
          placeholder={stock ? String(stock.rate) : undefined}
          onChange={(event) => setRateOverride(event.target.value)}
          inputMode="decimal"
          readOnly={newEntry || !stock || add.isPending}
        />
      </Field>
      <Field label="Discount %" id="line-discount">
        <Input
          id="line-discount"
          value={discountPercent}
          onChange={(event) => setDiscountPercent(event.target.value)}
          inputMode="decimal"
          placeholder="0"
          readOnly={add.isPending}
        />
      </Field>
      <Field label="Extra off" id="line-extra">
        <Input
          id="line-extra"
          value={extraOff}
          onChange={(event) => setExtraOff(event.target.value)}
          inputMode="decimal"
          placeholder="₹"
          readOnly={add.isPending}
        />
      </Field>
      <Button type="submit" className="w-fit rounded-full" disabled={!canAdd || add.isPending}>
        {add.isPending ? "Adding…" : "Add"}
      </Button>
      <div className="col-span-full text-sm text-muted-foreground" aria-live="polite">
        {stock ? (
          <p>
            {stock.productCode} · {stock.groupName} · {stock.productName} ·{" "}
            {formatRupees(stock.rate)} ·{" "}
            {canAdd
              ? `${stock.available} ${stock.unit === "MT" ? "m left" : "left"}`
              : "Unavailable"}
          </p>
        ) : number && (number !== lookup || preview.isPending) ? (
          <p>Looking up inventory…</p>
        ) : preview.error instanceof Error && lookup === number ? (
          <p className="text-destructive">{preview.error.message}</p>
        ) : null}
        <p>
          Scan the inventory number, check the quantity, then choose Add. Enter a discount if
          needed.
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
}: {
  line: { id: string; inventoryNo: string; quantity: number };
  invoiceId: string;
  onSaved: () => void;
  removeFromBill?: boolean;
}) {
  const [qty, setQty] = useState(String(line.quantity));
  const whole = removeFromBill || line.quantity <= 1;
  return (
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
          const prompt = removeFromBill
            ? `Remove ${line.inventoryNo} from this bill and put it back in stock?`
            : `Return ${quantity} of ${line.inventoryNo}? It goes back on the shelf.`;
          if (!window.confirm(prompt)) return;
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
        }}
      >
        {removeFromBill ? "Remove" : "Return"}
      </Button>
    </div>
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
      toast.success(mode === "PENDING" ? "Pending payment recorded." : "Collection saved.");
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

function NewBillForm({ onCreated }: { onCreated: (id: string) => void }) {
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [walkIn, setWalkIn] = useState("");
  const [phone, setPhone] = useState("");
  const [address, setAddress] = useState("");
  const [newCard, setNewCard] = useState(false);
  const opening = useRef(false);
  const savedCustomer = useRef<{ input: string; id: string } | null>(null);
  useUnsavedWork(
    "new-bill",
    q.trim().length > 0 ||
      walkIn.trim().length > 0 ||
      phone.trim().length > 0 ||
      address.trim().length > 0,
  );
  const search = useDeferredValue(q.trim());
  const customers = useQuery({
    queryKey: ["customers", "bill", search, page],
    queryFn: () => {
      const params = new URLSearchParams({ q: search, page: String(page) });
      return apiFetch<{ customers: Customer[]; total: number }>(
        `/api/customers?${params.toString()}`,
      );
    },
  });
  const matches = (customers.data?.customers ?? []).filter(
    (customer) => !isUnrecordedName(customer.name),
  );
  const searching = q.trim() !== search || customers.isPending;
  const singleMatch = search && !searching && customers.data?.total === 1 ? matches[0] : undefined;
  const create = useMutation({
    mutationFn: async (selectedId: string | undefined) => {
      let id = selectedId;
      if (!id) {
        if (!walkIn.trim()) throw new Error("Enter the customer’s name.");
        const customer = {
          name: walkIn.trim(),
          address: address.trim(),
          phone: phone.trim(),
          bookNo: "",
          confirmDuplicate: true,
        };
        const input = JSON.stringify(customer);
        if (savedCustomer.current?.input === input) {
          id = savedCustomer.current.id;
        } else {
          const saved = await apiFetch<{ customer: Customer }>("/api/customers", {
            method: "POST",
            body: input,
          });
          id = saved.customer.id;
          savedCustomer.current = { input, id };
        }
      }
      return apiFetch<{ invoice: InvoiceDetail }>("/api/invoices", {
        method: "POST",
        body: JSON.stringify({ customerId: id }),
      });
    },
    onSuccess: (result) => onCreated(result.invoice.id),
    onSettled: () => {
      opening.current = false;
    },
  });
  function begin(customerId?: string) {
    if (opening.current) return;
    opening.current = true;
    create.mutate(customerId);
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (newCard && walkIn.trim()) begin();
        else if (!newCard && singleMatch) begin(singleMatch.id);
      }}
    >
      <Field label="Find customer" id="bill-customer-search">
        <Input
          id="bill-customer-search"
          value={q}
          onChange={(event) => {
            setQ(event.target.value);
            setPage(1);
            create.reset();
          }}
          placeholder="Name, phone, address or book no."
          autoFocus
          disabled={create.isPending}
        />
      </Field>
      {searching ? (
        <p role="status" className="text-sm text-muted-foreground">
          Searching customers…
        </p>
      ) : null}
      {customers.error instanceof Error ? (
        <p role="alert" className="text-sm text-destructive">
          {customers.error.message}
        </p>
      ) : null}
      {!searching && matches.length > 0 ? (
        <div className="max-h-96 overflow-auto rounded-xl border border-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Address</TableHead>
                <TableHead>Phone no.</TableHead>
                <TableHead>Book no.</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {matches.map((customer) => (
                <TableRow key={customer.id}>
                  <TableCell className="font-medium">{customer.name}</TableCell>
                  <TableCell>{customer.address}</TableCell>
                  <TableCell>{customer.phone}</TableCell>
                  <TableCell>{customer.bookNo}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      aria-label={`Open bill for ${customerMatchLabel(customer)}`}
                      disabled={create.isPending}
                      onClick={() => begin(customer.id)}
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
      {!searching && customers.isSuccess && matches.length === 0 ? (
        <p className="text-sm text-muted-foreground">No matching customers.</p>
      ) : null}
      {!searching && customers.data ? (
        <ListFooter
          page={page}
          total={customers.data.total}
          shown={matches.length}
          onPage={(nextPage) => {
            if (!create.isPending) setPage(nextPage);
          }}
        />
      ) : null}
      <Button
        type="button"
        variant="outline"
        aria-expanded={newCard}
        disabled={create.isPending}
        onClick={() => {
          if (!newCard && !phone && /^[+\d][\d ()-]{6,19}$/.test(q.trim())) setPhone(q.trim());
          setNewCard(!newCard);
          create.reset();
        }}
      >
        {newCard ? "Close new customer card" : "Add a separate customer card"}
      </Button>
      {newCard ? (
        <div className="space-y-3 rounded-lg border p-3">
          <Field label="Customer name" id="bill-walk-in">
            <Input
              id="bill-walk-in"
              value={walkIn}
              onChange={(event) => setWalkIn(event.target.value)}
              maxLength={120}
              disabled={create.isPending}
              autoFocus
              required
            />
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Phone (optional)" id="bill-walk-in-phone">
              <Input
                id="bill-walk-in-phone"
                value={phone}
                onChange={(event) => setPhone(event.target.value)}
                type="tel"
                maxLength={20}
                disabled={create.isPending}
              />
            </Field>
            <Field label="Address (optional)" id="bill-walk-in-address">
              <Input
                id="bill-walk-in-address"
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                maxLength={300}
                disabled={create.isPending}
              />
            </Field>
          </div>
          <p className="text-xs text-muted-foreground">
            Use a separate card when two people share a phone number.
          </p>
        </div>
      ) : null}
      {create.isPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          Opening bill…
        </p>
      ) : null}
      {create.error instanceof Error ? (
        <p role="alert" className="text-sm text-destructive">
          {create.error.message}
        </p>
      ) : null}
      <Button
        type="submit"
        className="rounded-full"
        disabled={create.isPending || (newCard ? !walkIn.trim() : !singleMatch)}
      >
        {create.isPending ? "Opening…" : newCard ? "Create card and start bill" : "Open bill"}
      </Button>
    </form>
  );
}

function salesBillHtml(invoice: InvoiceDetail): string {
  const gross = invoice.lines.reduce((sum, line) => sum + lineAmount(line.quantity, line.rate), 0);
  const discount = invoice.lines.reduce((sum, line) => sum + line.discount, 0);
  const collected = invoice.payments
    .filter((payment) => payment.mode !== "PENDING")
    .reduce((sum, payment) => sum + payment.amount, 0);
  const lines = invoice.lines
    .map(
      (line, index) =>
        `<tr><td><h4>${index + 1}</h4></td><td><h4>${escapePrint(line.productName)}</h4></td><td><h4>${plainAmount(line.amount)}</h4></td></tr>`,
    )
    .join("");
  return `<table class="receipt-header"><tbody>${shopHeading()}<tr><th class="center" colspan="2"><h4>SALES BILL</h4></th></tr>${slipRow("BILL NO.", invoice.billNo)}${slipRow("DATE", legacyDate(invoice.billedOn))}${slipRow("NAME", invoice.customerName)}${slipRow("MOBILE NO.", invoice.customerPhone)}</tbody></table><table class="receipt-items"><thead><tr><th><h4>SL.NO.</h4></th><th><h4>PARTICULARS</h4></th><th><h4>AMOUNT</h4></th></tr></thead><tbody>${lines}</tbody></table><table class="receipt-totals"><tbody>${slipRow("GROSS", plainAmount(gross))}${slipRow("DISCOUNT", plainAmount(discount))}${slipRow("NET TOTAL", plainAmount(invoice.total))}${slipRow("PAID", plainAmount(collected))}${slipRow("BALANCE", plainAmount(invoice.balance))}</tbody></table><table class="receipt-footer"><tbody><tr><th><h4>NOTE : <br>1. Any complaint for goods should be made within 3 days.<br>2. We are not responsible for any damage or colour fades.</h4></th></tr></tbody></table>`;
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
              columns: ["Bill no.", "Date", "Net", "Collected", "Balance", "Status"],
              rows: data.invoices.map((bill) => [
                bill.billNo,
                bill.billedOn,
                bill.total,
                bill.collected,
                bill.balance,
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
                columns: ["Bill no.", "Date", "Customer", "Net", "Collected", "Balance", "Status"],
                rows: data.invoices.map((bill) => [
                  bill.billNo,
                  bill.billedOn,
                  bill.customerName,
                  bill.total,
                  bill.collected,
                  bill.balance,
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
                  "Still due",
                  "Unpaid bills",
                  "Pending promised",
                  ...PAYMENT_MODES.filter((mode) => mode !== "PENDING").map(paymentModeLabel),
                ],
                rows: [
                  [
                    day.date,
                    day.bills,
                    day.billed,
                    day.collected,
                    day.due,
                    day.unpaid,
                    day.pending,
                    ...PAYMENT_MODES.filter((mode) => mode !== "PENDING").map(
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

function shopDateOffset(today: string, days: number): string {
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

function previousMonthRange(today: string): { from: string; to: string } {
  const [year = 0, month = 1] = today.split("-").map(Number);
  const previous = new Date(Date.UTC(year!, month! - 2, 1, 12));
  const end = new Date(Date.UTC(year!, month! - 1, 0, 12));
  return { from: previous.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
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
    <TableHead>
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
