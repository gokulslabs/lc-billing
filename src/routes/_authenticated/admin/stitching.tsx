import { useDeferredValue, useState, type ReactNode } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Eye, Pencil, Search, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api";
import { useResolvedStaffAccess } from "@/hooks/use-staff-access";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { useUnsavedWork } from "@/hooks/use-unsaved-work";
import { unsavedWork } from "@/lib/unsaved";
import {
  customerSchema,
  isUnrecordedName,
  type Customer,
  type CustomerHistory,
  type CustomerMeasurementCard,
} from "@/lib/customers";
import { formatRupees } from "@/lib/products";
import type { StitchingProcess } from "@/lib/settings";
import { billStatusLabel, NEW_COUNTER_FROM } from "@/lib/sales";
import {
  STITCHING_STATUSES,
  STITCHING_DESCRIPTIONS,
  type StitchingMeasurement,
  type StitchingOrder,
  type StitchingProduct,
  type StitchingStatus,
  measurementWhatsAppUrl,
} from "@/lib/stitching";
import { printableMeasurements, stitchingMeasurementRowsHtml } from "@/lib/stitching-print";
import { useFamilyMeasurements } from "@/hooks/use-family-measurements";
import type {
  TailorOption,
  TailoringBilling,
  TailoringListDetails,
} from "@/lib/tailoring-workflow";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import {
  escapePrint,
  legacyDate,
  plainAmount,
  printStitchingSlipInSameTab,
  shopHeading,
  slipRow,
} from "@/components/app/ShopSlip";
import { ListFooter } from "@/components/app/ListFooter";
import { PAGE_SIZE } from "@/lib/paging";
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
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export const Route = createFileRoute("/_authenticated/admin/stitching")({
  head: () => ({
    meta: [
      { title: "Stitching — Ladies Collections" },
      { name: "description", content: "Tailoring orders and measurements for Ladies Collections." },
    ],
  }),
  component: StitchingPage,
});

function StitchingPage() {
  const masterOnly = Boolean(useResolvedStaffAccess().masterId);
  const [orderId, setOrderId] = useState<string | "new" | null>(() =>
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("order") : null,
  );
  const [initialCustomerId, setInitialCustomerId] = useState(() =>
    new URLSearchParams(window.location.search).get("customer"),
  );
  const [readOnly, setReadOnly] = useState(false);
  function openOrder(id: string, view = false) {
    setReadOnly(view);
    setOrderId(id);
  }
  function closeOrder() {
    if (unsavedWork() && !window.confirm("Leave this tailoring form and discard unsaved changes?"))
      return;
    const search = new URLSearchParams(window.location.search);
    if (search.has("order")) {
      search.delete("order");
      search.delete("customer");
      window.history.replaceState(
        window.history.state,
        "",
        search.size ? `?${search}` : "/admin/stitching",
      );
    }
    setInitialCustomerId(null);
    setOrderId(null);
  }
  const screen = orderId && !(masterOnly && orderId === "new") && (
    <OrderScreen
      key={orderId}
      id={orderId === "new" ? null : orderId}
      readOnly={readOnly || masterOnly}
      initialCustomerId={orderId === "new" ? initialCustomerId : null}
      onBack={closeOrder}
      onCreated={(id) => {
        window.history.replaceState(
          window.history.state,
          "",
          `/admin/stitching?order=${encodeURIComponent(id)}`,
        );
        openOrder(id);
      }}
    />
  );
  return (
    <>
      <div hidden={Boolean(orderId && orderId !== "new")}>
        <OrderList onOpen={openOrder} />
      </div>
      {orderId === "new" ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) closeOrder();
          }}
        >
          <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>New tailoring order</DialogTitle>
              <DialogDescription>
                Choose a customer and enter the details for the new job.
              </DialogDescription>
            </DialogHeader>
            {screen}
          </DialogContent>
        </Dialog>
      ) : (
        screen
      )}
    </>
  );
}

function OrderList({ onOpen }: { onOpen: (id: string, readOnly?: boolean) => void }) {
  const masterOnly = Boolean(useResolvedStaffAccess().masterId);
  const [records, setRecords] = useState(
    () => !masterOnly && new URLSearchParams(window.location.search).get("view") === "records",
  );
  const view = records ? "records" : "orders";
  const isAdmin = useIsAdmin();
  const cache = useQueryClient();
  const [q, setQ] = useState("");
  const [dateMode, setDateMode] = useState<"ordered" | "due">(records ? "ordered" : "due");
  const [month, setMonth] = useState("");
  const [year, setYear] = useState("");
  const currentYear = Number(localToday().slice(0, 4));
  const [date, setDate] = useState("");
  function addDateFilter(params: URLSearchParams) {
    if (date) params.set("date", date);
    else if (month) params.set("month", `${year || currentYear}-${month}`);
    else if (year) {
      params.set("from", `${year}-01-01`);
      params.set("to", `${year}-12-31`);
    }
    if (date || month || year) params.set("dateBy", dateMode);
  }
  const deferred = useDeferredValue(q);
  const opening =
    !masterOnly && typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("board") : null;
  const [status, setStatus] = useState(
    opening === "ready"
      ? "READY"
      : opening === "today" || opening === "week" || opening === "overdue"
        ? opening
        : "",
  );
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ column: string; direction: "asc" | "desc" } | null>(null);
  const dueFilter = ["soon", "today", "week", "overdue"].includes(status);
  const activeSort = sort ?? (dueFilter ? null : { column: "ordered_on", direction: "desc" });
  function sortHeader(label: string, column: string) {
    return (
      <TableHead
        aria-sort={
          activeSort?.column === column
            ? activeSort.direction === "asc"
              ? "ascending"
              : "descending"
            : undefined
        }
      >
        <button
          type="button"
          className="cursor-pointer hover:underline"
          onClick={() => {
            setSort({
              column,
              direction:
                activeSort?.column === column && activeSort.direction === "asc" ? "desc" : "asc",
            });
            setPage(1);
          }}
        >
          {label}{" "}
          <span aria-hidden="true">
            {activeSort?.column === column ? (activeSort.direction === "asc" ? "↑" : "↓") : "↕"}
          </span>
        </button>
      </TableHead>
    );
  }
  const orders = useQuery({
    queryKey: ["stitching-orders", view, deferred, status, page, sort, month, year, date, dateMode],
    enabled: status !== "board",
    queryFn: () => {
      const params = new URLSearchParams({ view, details: "1" });
      if (sort) {
        params.set("sort", sort.column);
        params.set("dir", sort.direction);
      }
      if (deferred.trim()) params.set("q", deferred.trim());
      if (status === "soon" || status === "today" || status === "week" || status === "overdue")
        params.set("due", status);
      else if (status && status !== "board") params.set("status", status);
      addDateFilter(params);
      params.set("page", String(page));
      return apiFetch<{
        orders: StitchingOrder[];
        total: number;
        details?: Record<string, TailoringListDetails> | null;
      }>(`/api/stitching-orders?${params.toString()}`);
    },
  });
  const rows = orders.data?.orders ?? [];
  const updateStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: StitchingStatus }) =>
      apiFetch(`/api/stitching-orders/${id}/status`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      }),
    onSuccess: async (_, { id }) => {
      await Promise.all([
        cache.invalidateQueries({ queryKey: ["stitching-orders"] }),
        cache.invalidateQueries({ queryKey: ["stitching-board"] }),
        cache.invalidateQueries({ queryKey: ["advanced-analytics"] }),
        cache.invalidateQueries({ queryKey: ["store-overview", "tailoring"] }),
        cache.invalidateQueries({ queryKey: ["reports", "stitching"] }),
        cache.invalidateQueries({ queryKey: ["stitching-order", id] }),
        cache.invalidateQueries({ queryKey: ["customers"] }),
      ]);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const deleteOrder = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/stitching-orders/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      toast.success("Order removed.");
      void cache.invalidateQueries({ queryKey: ["stitching-orders"] });
      void cache.invalidateQueries({ queryKey: ["stitching-board"] });
      void cache.invalidateQueries({ queryKey: ["reports", "stitching"] });
      void cache.invalidateQueries({ queryKey: ["advanced-analytics"] });
      void cache.invalidateQueries({ queryKey: ["store-overview", "tailoring"] });
      void cache.invalidateQueries({ queryKey: ["customers"] });
    },
    onError: (error) => toast.error(error.message),
  });
  function changeView(next: boolean) {
    setRecords(next);
    setStatus("");
    setPage(1);
    setDate("");
    setMonth("");
    setYear("");
    setDateMode(next ? "ordered" : "due");
    setSort(null);
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-semibold">Tailoring</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {status === "board"
              ? "Past the delivery date, due today, this week, and ready for pickup."
              : status === "overdue"
                ? "Pending and trial orders whose delivery date has passed."
                : "Manage measurements, fittings, and tailor assignments."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {status === "board" || masterOnly ? null : (
            <ExportExcelButton
              filename={records ? "customer-tailoring-records" : "stitching-orders"}
              load={async () => {
                const params = new URLSearchParams({ view, export: "1" });
                if (sort) {
                  params.set("sort", sort.column);
                  params.set("dir", sort.direction);
                }
                if (deferred.trim()) params.set("q", deferred.trim());
                if (
                  status === "soon" ||
                  status === "today" ||
                  status === "week" ||
                  status === "overdue"
                )
                  params.set("due", status);
                else if (status && status !== "board") params.set("status", status);
                addDateFilter(params);
                const data = await apiFetch<{ orders: StitchingOrder[] }>(
                  `/api/stitching-orders?${params.toString()}`,
                );
                return [
                  {
                    name: records ? "Customer records" : "Orders",
                    columns: [
                      "Order",
                      "Bill number",
                      "Bag",
                      "Customer",
                      "Phone",
                      "Garment",
                      "Ordered",
                      "Delivery",
                      ...(records ? [] : ["Status", "Amount"]),
                    ],
                    rows: data.orders.map((order) => [
                      order.orderNo,
                      order.billNo ?? "",
                      order.bagNo ?? "",
                      order.customerName,
                      order.customerPhone,
                      order.productName,
                      order.orderedOn,
                      order.deliveryOn ?? "",
                      ...(records ? [] : [order.status, order.amount]),
                    ]),
                  },
                ];
              }}
            />
          )}
          {!masterOnly && <Button className="rounded-full" onClick={() => onOpen("new")}>
            New tailoring order
          </Button>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2" aria-label="Tailoring views">
        <Button
          size="sm"
          variant={records ? "outline" : "default"}
          aria-pressed={!records}
          onClick={() => changeView(false)}
        >
          Orders
        </Button>
        {!masterOnly && <Button
          size="sm"
          variant={records ? "default" : "outline"}
          aria-pressed={records}
          onClick={() => changeView(true)}
        >
          Customer tailoring records
        </Button>}
      </div>
      <section
        aria-labelledby="tailoring-list-heading"
        className="min-w-0 overflow-hidden rounded-xl border bg-card"
      >
        <div className="space-y-3 border-b p-4">
          <h2 id="tailoring-list-heading" className="font-semibold">
            {records
              ? "Customer tailoring records"
              : status === "board"
                ? "Tailoring board"
                : "Tailoring orders"}
          </h2>
          {status !== "board" ? (
            <div className="flex flex-wrap items-center gap-2 sm:gap-3">
              <div className="relative w-full sm:min-w-44 sm:flex-1">
                <Search
                  aria-hidden
                  className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground"
                />
                <Input
                  value={q}
                  onChange={(event) => {
                    setQ(event.target.value);
                    setPage(1);
                  }}
                  aria-label="Search tailoring"
                  placeholder="Search tailoring"
                  className="pl-9"
                />
              </div>
              {!records ? (
                <div
                  role="group"
                  aria-label="Date to filter"
                  className="inline-flex rounded-md bg-muted p-0.5"
                >
                  {(
                    [
                      ["due", "Due date"],
                      ["ordered", "Order date"],
                    ] as const
                  ).map(([mode, label]) => (
                    <Button
                      key={mode}
                      type="button"
                      size="sm"
                      variant="ghost"
                      aria-pressed={dateMode === mode}
                      className="h-8 px-2.5 aria-pressed:bg-background aria-pressed:text-primary aria-pressed:shadow-sm"
                      onClick={() => {
                        setDateMode(mode);
                        setPage(1);
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              ) : null}
              <label>
                <span className="sr-only">Date</span>
                <Input
                  className="w-36"
                  type="date"
                  value={date}
                  onChange={(event) => {
                    setDate(event.target.value);
                    setMonth("");
                    setYear("");
                    setPage(1);
                  }}
                />
              </label>
              <label>
                <span className="sr-only">Month</span>
                <select
                  className="h-9 rounded-md border bg-background px-2 text-sm"
                  aria-label="Month"
                  value={month}
                  onChange={(event) => {
                    setMonth(event.target.value);
                    setDate("");
                    setPage(1);
                  }}
                >
                  <option value="">All months</option>
                  {Array.from({ length: 12 }, (_, index) => (
                    <option value={String(index + 1).padStart(2, "0")} key={index}>
                      {new Intl.DateTimeFormat("en-IN", { month: "long", timeZone: "UTC" }).format(
                        new Date(Date.UTC(2000, index, 1)),
                      )}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span className="sr-only">Year</span>
                <select
                  className="h-9 rounded-md border bg-background px-2 text-sm"
                  aria-label="Year"
                  value={year || (month ? String(currentYear) : "")}
                  onChange={(event) => {
                    setYear(event.target.value);
                    if (!event.target.value) setMonth("");
                    setDate("");
                    setPage(1);
                  }}
                >
                  <option value="">All years</option>
                  {Array.from(
                    { length: currentYear - 1998 },
                    (_, index) => currentYear + 1 - index,
                  ).map((value) => (
                    <option key={value} value={String(value)}>
                      {value}
                    </option>
                  ))}
                </select>
              </label>
              {month || year || date ? (
                <Button
                  size="sm"
                  type="button"
                  variant="ghost"
                  onClick={() => {
                    setMonth("");
                    setYear("");
                    setDate("");
                    setPage(1);
                  }}
                >
                  Clear dates
                </Button>
              ) : null}
              {orders.data ? (
                <p
                  className="ml-auto whitespace-nowrap text-sm text-muted-foreground"
                  aria-live="polite"
                >
                  {orders.data.total} {orders.data.total === 1 ? "record" : "records"}
                </p>
              ) : null}
            </div>
          ) : null}
          {!records ? (
            <details open={status === "board" || undefined} className="text-sm">
              <summary className="w-fit cursor-pointer rounded-sm text-muted-foreground hover:text-foreground">
                More filters{status && status !== "board" ? " · status filter active" : ""}
              </summary>
              <div className="mt-3 space-y-3">
                <div className="flex flex-wrap gap-2" aria-label="Order views">
                  {(
                    [
                      ["", "All orders"],
                      ["today", "Due today"],
                      ["week", "Due this week"],
                      ["READY", "Ready for pickup"],
                      ["overdue", "Overdue"],
                      ...(!masterOnly ? [["board", "Board"] as const] : []),
                    ] as const
                  ).map(([key, label]) => (
                    <Button
                      key={key}
                      size="sm"
                      type="button"
                      variant={status === key ? "default" : "outline"}
                      onClick={() => {
                        setStatus(key);
                        setPage(1);
                      }}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-3">
                  <Select
                    value={status || "all"}
                    onValueChange={(value) => {
                      setStatus(value === "all" ? "" : value);
                      setPage(1);
                    }}
                  >
                    <SelectTrigger aria-label="Filter tailoring status" className="w-52">
                      <SelectValue placeholder="Due soon" />
                    </SelectTrigger>
                    <SelectContent>
                      {!masterOnly && <SelectItem value="board">Board</SelectItem>}
                      <SelectItem value="overdue">Past the delivery date</SelectItem>
                      <SelectItem value="today">Due today</SelectItem>
                      <SelectItem value="week">This week</SelectItem>
                      <SelectItem value="soon">Due soon</SelectItem>
                      <SelectItem value="all">All statuses</SelectItem>
                      {STITCHING_STATUSES.map((item) => (
                        <SelectItem key={item} value={item}>
                          {item === "PENDING"
                            ? "All pending"
                            : item === "TRIAL"
                              ? "Trial"
                              : item === "READY"
                                ? "Ready"
                                : item === "DELIVERED"
                                  ? "Delivered"
                                  : item}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {status !== "board" ? (
                    <Select
                      value={
                        activeSort?.column === "ordered_on"
                          ? activeSort.direction
                          : sort?.column === "bag_no" || sort?.column === "product"
                            ? sort.column
                            : sort
                              ? "column"
                              : "due"
                      }
                      onValueChange={(value) => {
                        setSort(
                          value === "bag_no" || value === "product"
                            ? { column: value, direction: "asc" }
                            : value === "due"
                              ? null
                              : {
                                  column: "ordered_on",
                                  direction: value === "asc" ? "asc" : "desc",
                                },
                        );
                        setPage(1);
                      }}
                    >
                      <SelectTrigger aria-label="Sort orders" className="w-44">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="desc">Newest first</SelectItem>
                        <SelectItem value="asc">Oldest first</SelectItem>
                        <SelectItem value="bag_no">Bag number</SelectItem>
                        <SelectItem value="product">Garment</SelectItem>
                        {dueFilter ? <SelectItem value="due">Due date first</SelectItem> : null}
                        {sort && !["ordered_on", "bag_no", "product"].includes(sort.column) ? (
                          <SelectItem value="column" disabled>
                            Column sort
                          </SelectItem>
                        ) : null}
                      </SelectContent>
                    </Select>
                  ) : null}
                </div>
              </div>
            </details>
          ) : null}
        </div>
        {orders.isLoading ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            Loading…
          </p>
        ) : null}
        {orders.error instanceof Error ? (
          <p role="alert" className="p-4 text-sm text-destructive">
            {orders.error.message}
          </p>
        ) : null}
        {status !== "board" && orders.data && rows.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">
            {records ? "No customer tailoring records match." : "No tailoring orders match."}
          </p>
        ) : null}
        {status !== "board" && rows.length > 0 ? (
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow>
                {sortHeader(records ? "Reference" : "Order", "order_no")}
                {sortHeader("Customer", "customer")}
                {records ? (
                  <TableHead>Recorded</TableHead>
                ) : (
                  <>
                    <TableHead>Tailor</TableHead>
                    <TableHead>Due</TableHead>
                    {!masterOnly && <><TableHead>Charge</TableHead><TableHead>Billing</TableHead></>}
                    {sortHeader("Status", "status")}
                  </>
                )}
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((order) => {
                const details = orders.data?.details?.[order.id];
                return (
                  <TableRow key={order.id}>
                    <TableCell>
                      <button
                        type="button"
                        className="text-left font-medium hover:underline"
                        onClick={() => onOpen(order.id, records || masterOnly)}
                      >
                        {order.productName || "Tailoring"}
                      </button>
                      <p className="text-xs text-muted-foreground">
                        {order.orderNo}
                        {!masterOnly && order.billNo ? ` · Bill ${order.billNo}` : ""}
                        {order.bagNo ? ` · Bag ${order.bagNo}` : ""}
                      </p>
                      {order.wearer ? (
                        <p className="text-xs text-primary">For {order.wearer}</p>
                      ) : null}
                      {order.size || order.design ? (
                        <p className="text-xs text-muted-foreground">
                          {[order.design, order.size].filter(Boolean).join(" · ")}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      {order.customerName && masterOnly ? <span>{order.customerName}</span> : order.customerName ? (
                        <Link
                          to="/admin/customers/$customerId"
                          params={{ customerId: order.customerId }}
                          className="font-medium hover:underline"
                        >
                          {customerNameLines(order.customerName).join(" / ")}
                        </Link>
                      ) : null}
                      {order.customerPhone ? (
                        <p className="text-xs text-muted-foreground">{order.customerPhone}</p>
                      ) : null}
                    </TableCell>
                    {records ? (
                      <TableCell>{slashDate(order.orderedOn)}</TableCell>
                    ) : (
                      <>
                        <TableCell className="whitespace-nowrap">
                          {details ? (details.tailorName ?? "Unassigned") : "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {order.deliveryOn ? slashDate(order.deliveryOn) : "—"}
                        </TableCell>
                        {!masterOnly && <>
                        <TableCell className="whitespace-nowrap tabular-nums">
                          {formatRupees(order.amount)}
                        </TableCell>
                        <TableCell>
                          {details?.bill && masterOnly ? (
                            <span className="text-xs">Bill {details.bill.billNo}</span>
                          ) : details?.bill ? (
                            <a
                              className="whitespace-nowrap rounded-md bg-emerald-500/10 px-2 py-1 text-xs font-medium hover:underline"
                              href={`/admin/sales?bill=${encodeURIComponent(details.bill.id)}`}
                            >
                              Bill {details.bill.billNo}
                            </a>
                          ) : !masterOnly && details?.billingEnabled && order.amount > 0 ? (
                            <a
                              className="whitespace-nowrap text-sm font-medium text-primary hover:underline"
                              href={`/admin/sales?${new URLSearchParams({ view: "new", customer: order.customerId, stitching: order.orderNo })}`}
                            >
                              Create bill
                            </a>
                          ) : (
                            <span className="whitespace-nowrap text-xs text-muted-foreground">
                              {details
                                ? details.billingEnabled
                                  ? "No charge"
                                  : "Review history"
                                : "—"}
                            </span>
                          )}
                        </TableCell>
                        </>}
                        <TableCell>
                          <select
                            aria-label={`Status for order ${order.orderNo}`}
                            value={order.status}
                            disabled={updateStatus.isPending}
                            className={`h-8 rounded-full border px-2 text-xs font-medium ${order.status === "READY" ? "bg-emerald-500/10" : order.status === "TRIAL" ? "bg-sky-500/10" : order.status === "PENDING" ? "bg-amber-500/15" : "bg-muted"}`}
                            onChange={(event) => {
                              const status = event.target.value as StitchingStatus;
                              if (
                                !window.confirm(
                                  `Mark order ${order.orderNo} ${status.toLowerCase()}?`,
                                ) ||
                                !confirmOldOrder(order.deliveryOn)
                              )
                                return;
                              updateStatus.mutate({ id: order.id, status });
                            }}
                          >
                            {STITCHING_STATUSES.map((value) => (
                              <option key={value} value={value}>
                                {value[0] + value.slice(1).toLowerCase()}
                              </option>
                            ))}
                          </select>
                        </TableCell>
                      </>
                    )}
                    <TableCell className="text-right">
                      <div className="flex justify-end">
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`View ${order.orderNo}`}
                          title="View"
                          onClick={() => onOpen(order.id, true)}
                        >
                          <Eye aria-hidden />
                        </Button>
                        {!records && !masterOnly ? (
                          <>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Edit ${order.orderNo}`}
                              title="Edit"
                              onClick={() => onOpen(order.id)}
                            >
                              <Pencil aria-hidden />
                            </Button>
                            {isAdmin ? (
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`Delete ${order.orderNo}`}
                                title="Delete"
                                disabled={deleteOrder.isPending}
                                onClick={() => {
                                  if (
                                    window.confirm(
                                      `Remove order ${order.orderNo}? This cannot be undone.`,
                                    )
                                  )
                                    deleteOrder.mutate(order.id);
                                }}
                              >
                                <Trash2 aria-hidden />
                              </Button>
                            ) : null}
                          </>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        ) : null}
        {status !== "board" && orders.data && orders.data.total > PAGE_SIZE ? (
          <div className="border-t px-4 py-3">
            <ListFooter
              page={page}
              total={orders.data.total}
              shown={rows.length}
              onPage={setPage}
            />
          </div>
        ) : null}
      </section>
      {status === "board" ? <StitchingBoard onOpen={onOpen} /> : null}
    </div>
  );
}

function StitchingBoard({ onOpen }: { onOpen: (id: string) => void }) {
  const queryClient = useQueryClient();
  const board = useQuery({
    queryKey: ["stitching-board"],
    queryFn: () =>
      apiFetch<{
        overdue: { orders: StitchingOrder[]; total: number };
        today: { orders: StitchingOrder[]; total: number };
        week: { orders: StitchingOrder[]; total: number };
        ready: { orders: StitchingOrder[]; total: number };
      }>("/api/stitching-orders/board"),
  });
  const columns = [
    ["Past the delivery date", board.data?.overdue],
    ["Due today", board.data?.today],
    ["This week", board.data?.week],
    ["Ready for pickup", board.data?.ready],
  ] as const;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {columns.map(([title, query]) => (
        <section key={title} className="rounded-2xl border border-border bg-card p-4">
          <h2 className="text-lg font-semibold">
            {title}
            {query ? ` · ${query.total}` : ""}
          </h2>
          {query && query.total > Math.min(8, query.orders.length) ? (
            <p className="mt-1 text-sm text-muted-foreground">
              Showing 8 of {query.total}. The orders list has the rest. Older orders stay on that
              list.
            </p>
          ) : null}
          {board.isLoading ? <p className="mt-3 text-sm text-muted-foreground">Loading…</p> : null}
          {board.error instanceof Error ? (
            <p className="mt-3 text-sm text-destructive">{board.error.message}</p>
          ) : null}
          <div className="mt-3 space-y-3">
            {(query?.orders ?? []).slice(0, 8).map((order) => (
              <article key={order.id} className="rounded-xl border border-border px-3 py-3">
                <button
                  type="button"
                  className="block w-full text-left"
                  onClick={() => onOpen(order.id)}
                >
                  <p className="font-medium">{order.customerName || "No name"}</p>
                  <p className="text-sm text-muted-foreground">
                    {order.productName} · bag {order.bagNo || "—"} · {order.deliveryOn || "no date"}{" "}
                    · {order.status}
                  </p>
                </button>
                <div className="mt-2 flex flex-wrap gap-1">
                  {STITCHING_STATUSES.filter(
                    (item) => item !== "PENDING" && item !== order.status,
                  ).map((item) => (
                    <Button
                      key={item}
                      variant="outline"
                      size="sm"
                      className="rounded-full"
                      onClick={() => {
                        const label =
                          item === "TRIAL" ? "Trial" : item === "READY" ? "Ready" : "Delivered";
                        if (!window.confirm(`Mark order ${order.orderNo} ${label}?`)) return;
                        if (!confirmOldOrder(order.deliveryOn)) return;
                        void apiFetch(`/api/stitching-orders/${order.id}/status`, {
                          method: "PATCH",
                          body: JSON.stringify({ status: item }),
                        })
                          .then(() => {
                            toast.success(
                              `${order.customerName || "Order"} is ${item.toLowerCase()}.`,
                            );
                            void queryClient.invalidateQueries({ queryKey: ["stitching-board"] });
                            void queryClient.invalidateQueries({
                              queryKey: ["reports", "stitching"],
                            });
                            void queryClient.invalidateQueries({
                              queryKey: ["advanced-analytics"],
                            });
                            void queryClient.invalidateQueries({
                              queryKey: ["store-overview", "tailoring"],
                            });
                            void queryClient.invalidateQueries({ queryKey: ["stitching-orders"] });
                          })
                          .catch((reason: Error) => toast.error(reason.message));
                      }}
                    >
                      {item === "TRIAL" ? "Trial" : item === "READY" ? "Ready" : "Delivered"}
                    </Button>
                  ))}
                </div>
              </article>
            ))}
            {!board.isLoading && (query?.orders.length ?? 0) === 0 ? (
              <p className="text-sm text-muted-foreground">None.</p>
            ) : null}
          </div>
        </section>
      ))}
    </div>
  );
}

function confirmOldOrder(deliveryOn: string | null): boolean {
  if (!deliveryOn || deliveryOn >= NEW_COUNTER_FROM) return true;
  return window.confirm("This delivery date is before 26 Oct 2026. Change this one order?");
}

function OrderScreen({
  id,
  initialCustomerId,
  readOnly,
  onBack,
  onCreated,
}: {
  id: string | null;
  initialCustomerId: string | null;
  readOnly: boolean;
  onBack: () => void;
  onCreated: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const masterOnly = Boolean(useResolvedStaffAccess().masterId);
  const products = useQuery({
    queryKey: ["stitching-products"],
    queryFn: () => apiFetch<{ products: StitchingProduct[] }>("/api/stitching-orders/products"),
  });
  const existing = useQuery({
    queryKey: ["stitching-order", id],
    enabled: Boolean(id),
    queryFn: () => apiFetch<{ order: StitchingOrder }>(`/api/stitching-orders/${id}`),
  });
  const workflow = useQuery({
    queryKey: ["stitching-billing", id],
    enabled: Boolean(id) && !masterOnly,
    queryFn: () =>
      apiFetch<{ billing: TailoringBilling | null }>(`/api/stitching-orders/${id}/billing`),
  });
  const billing = workflow.data?.billing;
  const tailors = useQuery({
    queryKey: ["tailor-options"],
    enabled: !readOnly,
    queryFn: () => apiFetch<{ tailors: TailorOption[] }>("/api/stitching-orders/tailors"),
  });
  const [assignmentOverride, setAssignmentOverride] = useState<string | null | undefined>(
    undefined,
  );
  const order = existing.data?.order;
  const tailorId = assignmentOverride === undefined ? (order?.masterId ?? null) : assignmentOverride;
  const processOptions = useQuery({
    queryKey: ["settings"],
    queryFn: () => apiFetch<{ processes: StitchingProcess[] }>("/api/settings"),
  });
  const [specification, setSpecification] = useState({
    wearer: "",
    design: "",
    size: "",
    notes: "",
    otherMeasurements: "",
  });
  const [description, setDescription] = useState("");
  const [processes, setProcesses] = useState<string[]>([]);
  const processNames = [
    ...new Set([
      ...(processOptions.data?.processes.map((process) => process.name) ?? []),
      ...(order?.processes ?? []),
    ]),
  ];
  const [customerQuery, setCustomerQuery] = useState("");
  const [mobileQuery, setMobileQuery] = useState("");
  const [customerId, setCustomerId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [initialCustomerUsed, setInitialCustomerUsed] = useState(false);
  const [productId, setProductId] = useState("");
  const [bagNo, setBagNo] = useState("");
  const [billNo, setBillNo] = useState("");
  const [orderedOn, setOrderedOn] = useState(localToday());
  const [deliveryOn, setDeliveryOn] = useState("");
  const [status, setStatus] = useState<StitchingStatus>("PENDING");
  const [amount, setAmount] = useState("0");
  const [measurements, setMeasurements] = useState<StitchingMeasurement[]>([]);
  const garment = products.data?.products.find((item) => item.id === productId);
  const { configured, additional } = orderMeasurementFields(
    garment?.measurements ?? [],
    measurements,
  );
  const preselected = useQuery({
    queryKey: ["customer-history", initialCustomerId, 1, 1],
    enabled: !id && Boolean(initialCustomerId),
    queryFn: () =>
      apiFetch<CustomerHistory>(
        `/api/customers/${initialCustomerId}/history?billsPage=1&ordersPage=1`,
      ),
  });
  const suggestedCustomer = preselected.data?.customer;
  if (!initialCustomerUsed && suggestedCustomer) {
    setInitialCustomerUsed(true);
    if (!customerId && !isUnrecordedName(suggestedCustomer.name)) selectCustomer(suggestedCustomer);
  }
  function selectCustomer(customer: Customer) {
    setCustomerId(customer.id);
    setCustomerName(customer.name);
    setCustomerPhone(customer.phone ?? "");
  }
  const cards = useQuery({
    queryKey: ["customer-measurement-cards", customerId],
    enabled: !id && Boolean(customerId && productId),
    queryFn: () =>
      apiFetch<{ cards: CustomerMeasurementCard[] }>(
        `/api/customers/${customerId}/measurement-cards`,
      ),
  });
  const family = useFamilyMeasurements(customerId, !readOnly);
  const availableProfiles =
    family.data?.profiles.filter((profile) => profile.productId === productId) ?? [];
  const reusable = cards.data?.cards.find(
    (card) =>
      card.productId === productId &&
      (card.personName ?? "").toLowerCase() === specification.wearer.trim().toLowerCase(),
  );
  function printCopy(next: "customer" | "office") {
    if (!order) return;
    const body = next === "customer" ? customerCopyHtml(order, !masterOnly) : officeCopyHtml(order);
    if (!printStitchingSlipInSameTab(body, next === "office")) {
      toast.error("Could not prepare the printout.");
    }
  }
  const [seen, setSeen] = useState<string | null>(null);
  const savedMeasurements = order?.measurements ?? [];
  const orderDirty = order
    ? customerId !== order.customerId ||
      productId !== order.productId ||
      bagNo !== (order.bagNo ?? "") ||
      billNo !== (order.billNo ?? "") ||
      orderedOn !== order.orderedOn ||
      deliveryOn !== (order.deliveryOn ?? "") ||
      status !== order.status ||
      amount !== String(order.amount) ||
      description !== (order.description ?? "") ||
      JSON.stringify(processes) !== JSON.stringify(order.processes ?? []) ||
      JSON.stringify(measurements) !== JSON.stringify(savedMeasurements)
    : customerQuery.trim().length > 0 ||
      customerId.length > 0 ||
      productId.length > 0 ||
      bagNo.trim().length > 0 ||
      billNo.trim().length > 0 ||
      deliveryOn.length > 0 ||
      amount !== "0" ||
      description !== "" ||
      processes.length > 0 ||
      measurements.some((row) => row.label.trim().length > 0 || row.value.trim().length > 0);
  const specificationDirty =
    specification.wearer !== (order?.wearer ?? "") ||
    specification.design !== (order?.design ?? "") ||
    specification.size !== (order?.size ?? "") ||
    specification.notes !== (order?.notes ?? "") ||
    specification.otherMeasurements !== (order?.otherMeasurements ?? "");
  useUnsavedWork(
    id ? `stitch-${id}` : "stitch-new",
    !readOnly &&
      !order?.customerRecord &&
      (orderDirty ||
        mobileQuery.trim().length > 0 ||
        specificationDirty ||
        assignmentOverride !== undefined),
  );
  const mode = id ?? "new";
  if (order && seen !== order.id) {
    setSeen(order.id);
    setSpecification({
      wearer: order.wearer ?? "",
      design: order.design ?? "",
      size: order.size ?? "",
      notes: order.notes ?? "",
      otherMeasurements: order.otherMeasurements ?? "",
    });
    setCustomerId(order.customerId);
    setCustomerName(order.customerName);
    setCustomerPhone(order.customerPhone);
    setProductId(order.productId);
    setBagNo(order.bagNo ?? "");
    setBillNo(order.billNo ?? "");
    setOrderedOn(order.orderedOn);
    setDeliveryOn(order.deliveryOn ?? "");
    setStatus(order.status);
    setAmount(String(order.amount));
    setDescription(order.description ?? "");
    setProcesses(order.processes ?? []);
    setMeasurements(order.measurements);
  }
  const customers = useQuery({
    queryKey: ["customers", "stitching", mobileQuery, customerQuery],
    enabled: !id && Boolean(mobileQuery.trim() || customerQuery.trim()) && !customerId,
    queryFn: () => {
      const params = new URLSearchParams();
      const search = mobileQuery.trim() || customerQuery.trim();
      if (search) params.set("q", search);
      const suffix = params.size ? `?${params.toString()}` : "";
      return apiFetch<{ customers: Customer[] }>(`/api/customers${suffix}`);
    },
  });

  const createCustomer = useMutation({
    mutationFn: async () => {
      const input = customerSchema.safeParse({
        name: customerQuery,
        phone: mobileQuery,
        address: "",
        bookNo: "",
      });
      if (!input.success)
        throw new Error(input.error.issues[0]?.message ?? "Check the customer details.");
      const create = (confirmDuplicate: boolean) =>
        apiFetch<{ customer: Customer }>("/api/customers", {
          method: "POST",
          body: JSON.stringify({ ...input.data, confirmDuplicate }),
        });
      try {
        return await create(false);
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes("already on another customer"))
          throw error;
        if (
          !window.confirm("This mobile number belongs to another customer. Create a separate card?")
        )
          return null;
        return create(true);
      }
    },
    onSuccess: (result) => {
      if (!result) return;
      selectCustomer(result.customer);
      void queryClient.invalidateQueries({ queryKey: ["customers"] });
    },
    onError: (error) => toast.error(error.message),
  });

  const save = useMutation({
    mutationFn: () => {
      const value = Number(amount);
      if (!customerId) throw new Error("Choose a customer.");
      if (!productId) throw new Error("Choose a stitching type.");
      if (!billNo.trim()) throw new Error("Enter the bill number.");
      if (!id && !deliveryOn) throw new Error("Choose a due date.");
      if (!Number.isFinite(value)) throw new Error("Enter an amount.");
      const body = JSON.stringify({
        customerId,
        productId,
        bagNo,
        billNo,
        orderedOn,
        deliveryOn,
        status,
        amount: value,
        description: description || null,
        processes,
        measurements: [...configured, ...additional]
          .filter(({ label, value }) => !label || value.trim())
          .map(({ label, value }) => ({ label, value })),
        ...specification,
        ...(assignmentOverride !== undefined ? { masterId: assignmentOverride } : {}),
      });
      if (id)
        return apiFetch<{ order: StitchingOrder }>(`/api/stitching-orders/${id}`, {
          method: "PATCH",
          body,
        });
      return apiFetch<{ order: StitchingOrder }>("/api/stitching-orders", { method: "POST", body });
    },
    onSuccess: (result) => {
      toast.success(id ? "Order updated." : "Order added.");
      setAssignmentOverride(undefined);
      void queryClient.invalidateQueries({ queryKey: ["stitching-orders"] });
      void queryClient.invalidateQueries({ queryKey: ["stitching-board"] });
      void queryClient.invalidateQueries({ queryKey: ["reports", "stitching"] });
      void queryClient.invalidateQueries({ queryKey: ["advanced-analytics"] });
      void queryClient.invalidateQueries({ queryKey: ["store-overview", "tailoring"] });
      void queryClient.invalidateQueries({ queryKey: ["customers"] });
      void queryClient.invalidateQueries({ queryKey: ["customer-measurement-cards", customerId] });
      void queryClient.invalidateQueries({ queryKey: ["stitching-order", result.order.id] });
      void queryClient.invalidateQueries({ queryKey: ["stitching-billing", result.order.id] });
      void queryClient.invalidateQueries({ queryKey: ["billable-stitching"] });
      if (!id) onCreated(result.order.id);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const remove = useMutation({
    mutationFn: () => apiFetch(`/api/stitching-orders/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      toast.success("Order removed.");
      void queryClient.invalidateQueries({ queryKey: ["stitching-orders"] });
      void queryClient.invalidateQueries({ queryKey: ["stitching-board"] });
      void queryClient.invalidateQueries({ queryKey: ["reports", "stitching"] });
      void queryClient.invalidateQueries({ queryKey: ["advanced-analytics"] });
      void queryClient.invalidateQueries({ queryKey: ["store-overview", "tailoring"] });
      onBack();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  function copyMeasurements(previous: StitchingMeasurement[]) {
    if (
      measurements.some((row) => row.value.trim()) &&
      !window.confirm("Replace the measurement values entered on this order?")
    )
      return false;
    setMeasurements(previous);
    return true;
  }

  function chooseProduct(nextId: string) {
    if (nextId === productId) return;
    if (
      measurements.some((row) => row.value.trim()) &&
      !window.confirm(
        "Changing the garment will clear the measurements entered for this order. Continue?",
      )
    )
      return;
    setProductId(nextId);
    setMeasurements([]);
  }

  if (existing.error) {
    return (
      <div className="space-y-3 p-6">
        <p role="alert" className="text-sm text-destructive">
          {existing.error.message}
        </p>
        <Button variant="outline" onClick={onBack}>
          Back to Tailoring
        </Button>
      </div>
    );
  }
  if (id && !order)
    return (
      <p className="p-6 text-sm" role="status">
        Loading tailoring details…
      </p>
    );
  if (order && (order.customerRecord || readOnly)) {
    return (
      <TailoringDetail order={order} billing={billing} onBack={onBack} printCopy={printCopy} />
    );
  }

  return (
    <div className={id ? "mx-auto max-w-5xl space-y-8 p-6 md:p-10" : "min-w-0"}>
      {id ? (
        <div>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-4xl font-semibold">
              {order ? `Order ${order.orderNo}` : "New order"}
            </h1>
            <Button type="button" variant="outline" onClick={onBack}>
              Order list
            </Button>
          </div>
          {order ? (
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <Button
                type="button"
                variant="outline"
                className="rounded-full"
                onClick={() => printCopy("customer")}
              >
                Customer copy
              </Button>
              <Button
                type="button"
                variant="outline"
                className="rounded-full"
                onClick={() => printCopy("office")}
              >
                Office copy
              </Button>
              <ExportExcelButton
                filename={`order-${order.orderNo}`}
                load={async () => [
                  {
                    name: "Measurements",
                    columns: ["Field", "Value"],
                    rows: order.measurements.map((measurement) => [
                      measurement.label,
                      measurement.value,
                    ]),
                  },
                ]}
              />
            </div>
          ) : null}
          <p className="mt-2 text-sm text-muted-foreground">
            Measurements stay as written, including values such as 36+4.
          </p>
        </div>
      ) : null}
      {order && billing ? (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
          <div>
            <h2 className="font-semibold">Billing</h2>
            <p className="text-sm text-muted-foreground">
              {billing.bill
                ? `Billed on ${billing.bill.billNo} · ${formatRupees(billing.bill.amount)} · Invoice ${billStatusLabel(billing.bill.status).toLowerCase()}`
                : billing.billingEnabled
                  ? order.amount > 0
                    ? "Unbilled"
                    : "Save a charge before billing this order."
                  : "Imported or existing order. Review its billing history before charging again."}
            </p>
          </div>
          {billing.bill ? (
            <Button asChild variant="outline">
              <a href={`/admin/sales?bill=${encodeURIComponent(billing.bill.id)}`}>Open invoice</a>
            </Button>
          ) : billing.billingEnabled && order.amount > 0 ? (
            <Button asChild>
              <a
                href={`/admin/sales?${new URLSearchParams({ view: "new", customer: order.customerId, stitching: order.orderNo })}`}
              >
                Add to invoice
              </a>
            </Button>
          ) : null}
        </section>
      ) : null}
      {workflow.error ? (
        <p role="alert" className="text-sm text-destructive">
          {workflow.error.message}
        </p>
      ) : null}
      {existing.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (
            order &&
            status !== order.status &&
            !window.confirm(`Mark order ${order.orderNo} ${status}?`)
          )
            return;
          if (order && status !== order.status && !confirmOldOrder(order.deliveryOn)) return;
          save.mutate();
        }}
      >
        {id ? (
          <p className="text-sm">{customerName}</p>
        ) : (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Mobile number" id="stitch-mobile">
                <Input
                  id="stitch-mobile"
                  type="tel"
                  placeholder="Search by mobile number"
                  readOnly={Boolean(customerId)}
                  value={customerId ? customerPhone : mobileQuery}
                  onChange={(event) => setMobileQuery(event.target.value)}
                />
              </Field>
              <Field label="Customer name" id="stitch-customer-search">
                <Input
                  id="stitch-customer-search"
                  placeholder="Search by name or book number"
                  readOnly={Boolean(customerId)}
                  value={customerId ? customerName : customerQuery}
                  onChange={(event) => setCustomerQuery(event.target.value)}
                />
              </Field>
            </div>
            {customerId ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">Selected customer · {customerName}</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    if (
                      measurements.some((row) => row.value.trim()) &&
                      !window.confirm("Change customer and clear these measurement values?")
                    )
                      return;
                    setCustomerId("");
                    setCustomerName("");
                    setCustomerPhone("");
                    setMobileQuery("");
                    setCustomerQuery("");
                    setSpecification({ ...specification, wearer: "" });
                    setMeasurements((current) =>
                      current.map(({ label }) => ({ label, value: "" })),
                    );
                  }}
                >
                  Change customer
                </Button>
              </div>
            ) : null}
            {!customerId && customers.isFetching ? (
              <p className="text-sm" role="status">
                Searching customers…
              </p>
            ) : null}
            {customers.error ? (
              <p role="alert" className="text-sm text-destructive">
                {customers.error.message}
              </p>
            ) : null}
            {!customerId && customers.data?.customers.length === 0 ? (
              <p className="text-sm text-muted-foreground">No customer cards match this search.</p>
            ) : null}
            {!customerId && customerQuery.trim() ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={createCustomer.isPending}
                onClick={() => createCustomer.mutate()}
              >
                {createCustomer.isPending ? "Adding customer…" : "Add customer card"}
              </Button>
            ) : null}
            {preselected.isError ? (
              <p className="text-sm text-destructive">
                Could not load the linked customer. Use search to choose a card.
              </p>
            ) : null}
            <div className="max-h-40 space-y-1 overflow-auto">
              {!customerId &&
                (customers.data?.customers ?? []).map((customer) => (
                  <button
                    key={customer.id}
                    type="button"
                    className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${customerId === customer.id ? "bg-accent" : "hover:bg-muted"}`}
                    aria-pressed={customerId === customer.id}
                    onClick={() => {
                      if (
                        customer.id !== customerId &&
                        measurements.some((row) => row.value.trim())
                      ) {
                        if (
                          !window.confirm(
                            "Changing the customer will clear the measurement values. Continue?",
                          )
                        )
                          return;
                        setMeasurements((current) =>
                          current.map(({ label }) => ({ label, value: "" })),
                        );
                      }
                      selectCustomer(customer);
                    }}
                  >
                    {[
                      customer.name,
                      customer.phone,
                      customer.bookNo && `Book ${customer.bookNo}`,
                      customer.address,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </button>
                ))}
            </div>
          </>
        )}
        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(14rem,1fr)]">
          <aside className="space-y-4 rounded-md border p-3 lg:col-start-2 lg:row-start-1">
            <h2 className="text-sm font-semibold">Order details</h2>
            <div className="space-y-3">
              <Field label="Order date" id="stitch-date">
                <Input
                  id="stitch-date"
                  type="date"
                  value={orderedOn}
                  onChange={(event) => setOrderedOn(event.target.value)}
                  required
                />
              </Field>
              <Field label="Bag no." id="stitch-bag">
                <Input
                  id="stitch-bag"
                  value={bagNo}
                  onChange={(event) => setBagNo(event.target.value)}
                  maxLength={40}
                />
              </Field>
              <Field label="Description" id="stitch-description">
                <Select
                  value={description || "none"}
                  onValueChange={(value) => setDescription(value === "none" ? "" : value)}
                >
                  <SelectTrigger id="stitch-description">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Select description</SelectItem>
                    {STITCHING_DESCRIPTIONS.map((option) => (
                      <SelectItem key={option} value={option}>
                        {option}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
            <fieldset className="space-y-2">
              <legend className="text-lg font-semibold">Process</legend>
              {processOptions.isLoading ? <p>Loading processes…</p> : null}
              {processOptions.isError ? (
                <p role="alert">Could not load the process options.</p>
              ) : null}
              {processNames.map((name) => (
                <label key={name} className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    checked={processes.includes(name)}
                    onChange={(event) => {
                      const checked = event.target.checked;
                      setProcesses((current) =>
                        checked ? [...current, name] : current.filter((item) => item !== name),
                      );
                    }}
                  />
                  {name}
                </label>
              ))}
            </fieldset>
          </aside>
          <div className="min-w-0 space-y-4 lg:col-start-1 lg:row-start-1">
            <Field label="Bill number" id="stitch-bill">
              <Input
                id="stitch-bill"
                value={billNo}
                maxLength={40}
                placeholder="Enter bill number"
                onChange={(event) => setBillNo(event.target.value)}
                required
              />
              <p className="text-xs text-muted-foreground">Enter the bill number for this order.</p>
            </Field>
            <Field label="Stitching for" id="stitch-wearer">
              <Input
                id="stitch-wearer"
                value={specification.wearer}
                maxLength={80}
                placeholder={customerName || "Customer"}
                onChange={(event) =>
                  setSpecification({ ...specification, wearer: event.target.value })
                }
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              {id ? (
                <div className="space-y-1">
                  <p className="text-sm font-medium">Garment</p>
                  <p className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
                    {order?.productName ?? "Loading garment…"}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    These measurements belong to order {order?.orderNo ?? "…"}.
                  </p>
                </div>
              ) : (
                <Field label="Stitching type" id="stitch-product">
                  <Select
                    value={productId}
                    onValueChange={chooseProduct}
                    disabled={!products.data?.products.length}
                  >
                    <SelectTrigger id="stitch-product">
                      <SelectValue
                        placeholder={products.isPending ? "Loading stitching types…" : "Choose"}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {(products.data?.products ?? []).map((product) => (
                        <SelectItem key={product.id} value={product.id}>
                          {product.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {products.isSuccess && products.data.products.length === 0 ? (
                    <p className="text-sm text-muted-foreground">
                      Add a garment in Tailoring settings.
                    </p>
                  ) : null}
                </Field>
              )}
              <Field label="Design / details (optional)" id="stitch-design">
                <Input
                  id="stitch-design"
                  value={specification.design}
                  maxLength={160}
                  placeholder="e.g. Bridal blouse, princess cut"
                  onChange={(event) =>
                    setSpecification({ ...specification, design: event.target.value })
                  }
                />
              </Field>
            </div>
            {products.error ? (
              <p role="alert" className="text-sm text-destructive">
                {products.error.message}
              </p>
            ) : null}
            {productId ? (
              <div className="space-y-3">
                {availableProfiles.length ? (
                  <section className="space-y-2 rounded-lg border bg-card p-3">
                    <h3 className="text-sm font-semibold">Family measurement cards</h3>
                    <div className="flex flex-wrap gap-2">
                      {availableProfiles.map((profile) => (
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          key={profile.id}
                          onClick={() => {
                            if (copyMeasurements(profile.measurements) !== false) {
                              setSpecification({ ...specification, wearer: profile.personName });
                            }
                          }}
                        >
                          Use {profile.personName}'s measurements
                        </Button>
                      ))}
                    </div>
                  </section>
                ) : null}
                {reusable ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3">
                    <p className="text-sm">
                      Saved customer measurements · Reference {reusable.orderNo}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => copyMeasurements(reusable.measurements)}
                    >
                      Use previous measurements
                    </Button>
                  </div>
                ) : null}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 className="text-lg font-semibold">
                    {garment?.name ? `${garment.name} measurements` : "Measurements"}
                  </h2>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      className="rounded-full"
                      onClick={() => {
                        const garment =
                          order?.productName ??
                          products.data?.products.find((item) => item.id === productId)?.name ??
                          "";
                        const url = measurementWhatsAppUrl({
                          customerName,
                          orderNo: order?.orderNo ?? "New",
                          garment,
                          measurements,
                        });
                        if (!url) {
                          toast.error("Enter measurements before sharing.");
                          return;
                        }
                        window.open(url, "_blank", "noopener,noreferrer");
                      }}
                    >
                      Share on WhatsApp
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="rounded-full"
                      onClick={() =>
                        setMeasurements((current) => [...current, { label: "", value: "" }])
                      }
                    >
                      Add row
                    </Button>
                  </div>
                </div>
                {products.isPending ? (
                  <p role="status" className="text-sm">
                    Loading measurement fields…
                  </p>
                ) : null}
                {garment && configured.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    This stitching type has no measurement fields in Settings.
                  </p>
                ) : null}
                {configured.length ? (
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {configured.map(({ id: fieldId, index, label, value }) => (
                      <div key={fieldId} className="min-w-0 space-y-1 rounded-md bg-muted/40 p-2">
                        <Label htmlFor={`stitch-field-${fieldId}`} className="block text-xs">
                          {label}
                        </Label>
                        <Input
                          id={`stitch-field-${fieldId}`}
                          value={value}
                          maxLength={40}
                          onChange={(event) => {
                            const next = event.target.value;
                            if (index === -1)
                              setMeasurements((current) => [...current, { label, value: next }]);
                            else updateRow(setMeasurements, index, { value: next });
                          }}
                        />
                      </div>
                    ))}
                  </div>
                ) : null}
                {additional.length ? (
                  <section className="space-y-2" aria-label="Additional measurements">
                    <h3 className="text-sm font-semibold">Additional measurements</h3>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                      {additional.map(({ index, label, value }, row) => (
                        <div key={index} className="min-w-0 space-y-1 rounded-md bg-muted/40 p-2">
                          <Input
                            aria-label={`Additional measurement ${row + 1} name`}
                            value={label}
                            placeholder="Measurement name"
                            maxLength={40}
                            onChange={(event) =>
                              updateRow(setMeasurements, index, { label: event.target.value })
                            }
                          />
                          <Input
                            aria-label={`Additional measurement ${row + 1} value`}
                            value={value}
                            placeholder="Value"
                            maxLength={40}
                            onChange={(event) =>
                              updateRow(setMeasurements, index, { value: event.target.value })
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </section>
                ) : null}
                <Field label="Other measurements (optional)" id="stitch-other-measurements">
                  <Textarea
                    id="stitch-other-measurements"
                    value={specification.otherMeasurements}
                    maxLength={1000}
                    onChange={(event) =>
                      setSpecification({ ...specification, otherMeasurements: event.target.value })
                    }
                  />
                </Field>
              </div>
            ) : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Assign Master" id="stitch-tailor">
                <select
                  id="stitch-tailor"
                  className="block h-9 w-full rounded-md border bg-background px-2"
                  value={tailorId ?? ""}
                  disabled={tailors.isPending || tailors.isError || save.isPending}
                  onChange={(event) => setAssignmentOverride(event.target.value || null)}
                >
                  <option value="">Unassigned</option>
                  {tailorId && !tailors.data?.tailors.some(({ id }) => id === tailorId) ? (
                    <option value={tailorId}>Previously assigned master</option>
                  ) : null}
                  {tailors.data?.tailors.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
                {tailors.data?.tailors.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    No active masters are available.
                  </p>
                ) : null}
                {tailors.error ? (
                  <p role="alert" className="text-sm text-destructive">
                    {tailors.error.message}
                  </p>
                ) : null}
              </Field>
              <Field label="Due date" id="stitch-delivery">
                <Input
                  id="stitch-delivery"
                  type="date"
                  value={deliveryOn}
                  required={!id}
                  onChange={(event) => setDeliveryOn(event.target.value)}
                />
              </Field>
              <Field label="Stitching charge ₹ (optional)" id="stitch-amount">
                <Input
                  id="stitch-amount"
                  readOnly={Boolean(billing?.bill)}
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  required
                />
              </Field>
              <Field label="Size (optional)" id="stitch-size">
                <Input
                  id="stitch-size"
                  value={specification.size}
                  maxLength={40}
                  placeholder="e.g. M, 38"
                  onChange={(event) =>
                    setSpecification({ ...specification, size: event.target.value })
                  }
                />
              </Field>
            </div>
            {id ? (
              <Field label="Status" id="stitch-status">
                <Select
                  value={status}
                  onValueChange={(value) => setStatus(value as StitchingStatus)}
                >
                  <SelectTrigger id="stitch-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {STITCHING_STATUSES.map((item) => (
                      <SelectItem key={item} value={item}>
                        {item}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            ) : null}
            <Field label="Notes" id="stitch-notes">
              <Textarea
                id="stitch-notes"
                value={specification.notes}
                maxLength={1000}
                onChange={(event) =>
                  setSpecification({ ...specification, notes: event.target.value })
                }
              />
            </Field>
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-3">
          {!id ? (
            <Button type="button" variant="outline" onClick={onBack}>
              Cancel
            </Button>
          ) : null}
          <Button type="submit" className="rounded-full" disabled={save.isPending}>
            {save.isPending ? "Saving…" : "Save"}
          </Button>
          {id ? (
            <Button
              type="button"
              variant="outline"
              className="rounded-full"
              disabled={remove.isPending}
              onClick={() => {
                if (!window.confirm(`Remove order ${order?.orderNo ?? ""}? This cannot be undone.`))
                  return;
                remove.mutate();
              }}
            >
              Remove
            </Button>
          ) : null}
        </div>
      </form>
    </div>
  );
}

function TailoringDetail({
  order,
  billing,
  onBack,
  printCopy,
}: {
  order: StitchingOrder;
  billing: TailoringBilling | null | undefined;
  onBack: () => void;
  printCopy: (copy: "customer" | "office") => void;
}) {
  const masterOnly = Boolean(useResolvedStaffAccess().masterId);
  const isAdmin = useIsAdmin();
  const [editingMeasurements, setEditingMeasurements] = useState(false);
  const details = [
    ["Garment", order.productName],
    ["Recorded", slashDate(order.orderedOn)],
    ["Bag", order.bagNo],
    ...(!masterOnly ? [["Bill number", order.billNo]] : []),
    ["Stitching for", order.wearer],
    ["Design / details", order.design],
    ["Size", order.size],
    [
      order.customerRecord ? "Original date on file" : "Due date",
      order.deliveryOn ? slashDate(order.deliveryOn) : null,
    ],
    ["Status", order.customerRecord ? null : order.status],
    ...(!masterOnly ? [[
      order.customerRecord ? "Amount on file" : "Charge",
      order.amount ? formatRupees(order.amount) : null,
    ]] : []),
    ["Description", order.description],
    ["Process", order.processes?.join(", ")],
    ["Other measurements", order.otherMeasurements],
    ["Notes", order.notes],
  ];
  return (
    <div className="mx-auto w-full max-w-4xl space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap justify-between gap-3">
        <div>
          <h1 className="font-semibold">
            {order.customerRecord ? "Customer tailoring record" : "Tailoring order"} {order.orderNo}
          </h1>
          {masterOnly ? <p className="text-sm">{order.customerName}</p> : <Link
            to="/admin/customers/$customerId"
            params={{ customerId: order.customerId }}
            className="text-sm text-primary hover:underline"
          >
            {order.customerName}
          </Link>}
        </div>
        <Button variant="outline" onClick={onBack}>
          Back to Tailoring
        </Button>
      </div>
      <dl className="grid gap-3 rounded-xl border bg-card p-4 sm:grid-cols-2">
        {details
          .filter(([, value]) => Boolean(value))
          .map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="whitespace-pre-wrap break-words text-sm">{value}</dd>
            </div>
          ))}
      </dl>
      <section className="space-y-3 rounded-xl border bg-card p-4">
        <h2 className="font-semibold">Measurements</h2>
        {order.measurements.length ? (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {order.measurements.map(({ label, value }, index) => (
              <div key={index} className="min-w-0 rounded bg-muted/50 p-2">
                <dt className="break-words text-xs text-muted-foreground">{label}</dt>
                <dd className="break-words text-sm font-medium">{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="text-sm text-muted-foreground">No measurements recorded.</p>
        )}
      </section>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => printCopy("customer")}>
          Customer copy
        </Button>
        <Button variant="outline" onClick={() => printCopy("office")}>
          Office copy
        </Button>
        {order.customerRecord && isAdmin && !masterOnly && (
          <Button variant="outline" onClick={() => setEditingMeasurements(true)}>
            <Pencil aria-hidden /> Edit measurements
          </Button>
        )}
        {masterOnly ? null : order.customerRecord ? (
          <Button asChild>
            <a href={`/admin/stitching?order=new&customer=${encodeURIComponent(order.customerId)}`}>
              New order for this customer
            </a>
          </Button>
        ) : billing?.bill ? (
          <Button asChild variant="outline">
            <a href={`/admin/sales?bill=${encodeURIComponent(billing.bill.id)}`}>Open invoice</a>
          </Button>
        ) : null}
      </div>
      {editingMeasurements && <CustomerRecordMeasurementsEditor order={order} onClose={() => setEditingMeasurements(false)} />}
    </div>
  );
}

function CustomerRecordMeasurementsEditor({ order, onClose }: { order: StitchingOrder; onClose: () => void }) {
  const [rows, setRows] = useState<StitchingMeasurement[]>(() => order.measurements.map(row => ({ ...row })));
  const cache = useQueryClient();
  const save = useMutation({
    mutationFn: () => apiFetch("/api/stitching-orders/" + order.id + "/measurements", {
      method: "PATCH", body: JSON.stringify({ measurements: rows }),
    }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["stitching-order", order.id] });
      void cache.invalidateQueries({ queryKey: ["stitching-orders"] });
      void cache.invalidateQueries({ queryKey: ["customer-measurement-cards", order.customerId] });
      void cache.invalidateQueries({ queryKey: ["customers"] });
      toast.success("Measurements saved.");
      onClose();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose(); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto">
        <DialogHeader><DialogTitle>Edit measurements</DialogTitle>
          <DialogDescription>Update the measurements on record {order.orderNo}.</DialogDescription>
        </DialogHeader>
        {rows.map((row, index) => (
          <div key={index} className="flex gap-2">
            <Input aria-label={"Measurement name " + (index + 1)} maxLength={40} value={row.label}
              onChange={e => setRows(old => old.map((r, i) => i === index ? { ...r, label: e.target.value } : r))} />
            <Input aria-label={"Measurement value " + (index + 1)} maxLength={40} value={row.value}
              onChange={e => setRows(old => old.map((r, i) => i === index ? { ...r, value: e.target.value } : r))} />
            <Button variant="ghost" aria-label={"Remove measurement " + (index + 1)}
              onClick={() => setRows(old => old.filter((_, i) => i !== index))}><Trash2 /></Button>
          </div>
        ))}
        <Button variant="outline" disabled={rows.length >= 40} onClick={() => setRows(old => [...old, { label: "", value: "" }])}>Add measurement</Button>
        <Button disabled={save.isPending} onClick={() => save.mutate()}>Save measurements</Button>
      </DialogContent>
    </Dialog>
  );
}

function garmentName(name: string): string {
  return name.replace(/ stitching$/i, "");
}

function customerNameLines(name: string): string[] {
  const parts = name
    .split(/\s+\/\s+/)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length ? parts : ["—"];
}

function customerCopyHtml(order: StitchingOrder, includeFinancials: boolean): string {
  return `<table><tbody>${shopHeading()}<tr><th class="center" colspan="2"><h4>${order.customerRecord ? "CUSTOMER TAILORING RECORD" : "CUSTOMER STITCHING ORDER COPY"}</h4></th></tr>${slipRow("ORDER NO.", order.orderNo)}${slipRow("DATE", legacyDate(order.orderedOn))}${slipRow("NAME", order.customerName)}${slipRow("MOBILE NO.", order.customerPhone)}${slipRow("PRODUCT", garmentName(order.productName))}${slipRow("EXPECTED RETURN DATE", order.deliveryOn ? legacyDate(order.deliveryOn) : "")}${includeFinancials ? slipRow("AMOUNT", plainAmount(order.amount)) : ""}<tr><th colspan="2"><h4>NOTE : <br>1. Any complaint for goods should be made within 3 days.<br>2. We are not responsible for any damage or colour fades.${includeFinancials ? "<br>3. Amount may vary as per the execution duration." : ""}</h4></th></tr></tbody></table>`;
}

function officeCopyHtml(order: StitchingOrder): string {
  const processes = (order.processes ?? [])
    .map(
      (process, index) =>
        `<tr><td><h4>${index + 1}</h4></td><td><h4>${escapePrint(process)}</h4></td></tr>`,
    )
    .join("");
  const measurements = printableMeasurements(order.measurements);
  const measurementTable = measurements.length
    ? `<h4 class="section-heading">MEASUREMENT DETAILS</h4><table class="measurement-table"><thead><tr><th>SL.NO.</th><th>TITLE</th><th>MEASUREMENT</th></tr></thead><tbody>${stitchingMeasurementRowsHtml(measurements)}</tbody></table>`
    : "";
  const processTable = processes
    ? `<h4 class="section-heading">PROCESS DETAILS</h4><table class="process-table"><thead><tr><th>SL.NO.</th><th>PROCESS</th></tr></thead><tbody>${processes}</tbody></table>`
    : "";
  return `<div class="office-copy"><table class="details-table"><tbody><tr><th class="office-heading" colspan="2"><h3>LADIES COLLECTION</h3><h4>Stitching Order Copy</h4></th></tr>${slipRow("ORDER NO.", order.orderNo)}${slipRow("DATE", legacyDate(order.orderedOn))}${slipRow("EXPECTED DATE", order.deliveryOn ? legacyDate(order.deliveryOn) : "")}${slipRow("NAME", order.customerName)}${slipRow("PRODUCT", garmentName(order.productName))}${slipRow("DESCRIPTION", order.description ?? "")}</tbody></table>${processTable}${measurementTable}</div>`;
}

function orderMeasurementFields(
  fields: StitchingProduct["measurements"],
  measurements: StitchingMeasurement[],
) {
  const key = (label: string) => label.trim().toLowerCase();
  const used = new Set<number>();
  const configured = fields.map(({ id, label }) => {
    const index = measurements.findIndex(
      (row, position) => !used.has(position) && key(row.label) === key(label),
    );
    if (index !== -1) used.add(index);
    return { id, label, index, value: measurements[index]?.value ?? "" };
  });
  const additional = measurements.flatMap((row, index) =>
    used.has(index) ? [] : [{ ...row, index }],
  );
  return { configured, additional };
}

function updateRow(
  setRows: (update: (current: StitchingMeasurement[]) => StitchingMeasurement[]) => void,
  index: number,
  patch: Partial<StitchingMeasurement>,
) {
  setRows((current) =>
    current.map((row, rowIndex) => (rowIndex === index ? { ...row, ...patch } : row)),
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
