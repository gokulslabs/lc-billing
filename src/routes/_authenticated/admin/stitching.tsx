import { useDeferredValue, useState, type ReactNode } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { useUnsavedWork } from "@/hooks/use-unsaved-work";
import {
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
  const [orderId, setOrderId] = useState<string | "new" | null>(() =>
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("order") : null,
  );
  const [initialCustomerId, setInitialCustomerId] = useState(() =>
    new URLSearchParams(window.location.search).get("customer"),
  );
  return (
    <>
      <div hidden={Boolean(orderId)}>
        <OrderList onOpen={setOrderId} />
      </div>
      {orderId ? (
        <OrderScreen
          id={orderId === "new" ? null : orderId}
          initialCustomerId={orderId === "new" ? initialCustomerId : null}
          onBack={() => {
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
          }}
          onCreated={(id) => {
            const pathname = `/admin/stitching?order=${encodeURIComponent(id)}`;
            window.history.replaceState(window.history.state, "", pathname);
            setOrderId(id);
          }}
        />
      ) : null}
    </>
  );
}

function OrderList({ onOpen }: { onOpen: (id: string | "new") => void }) {
  const isAdmin = useIsAdmin();
  const cache = useQueryClient();
  const [q, setQ] = useState("");
  const [dateMode, setDateMode] = useState<"ordered" | "due">("due");
  const [month, setMonth] = useState("");
  const [date, setDate] = useState("");
  function addDateFilter(params: URLSearchParams) {
    if (date) params.set("date", date);
    else if (month) params.set("month", month);
    if (date || month) params.set("dateBy", dateMode);
  }
  const deferred = useDeferredValue(q);
  const opening =
    typeof window !== "undefined" ? new URLSearchParams(window.location.search).get("board") : null;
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
    queryKey: ["stitching-orders", deferred, status, page, sort, month, date, dateMode],
    enabled: status !== "board",
    queryFn: () => {
      const params = new URLSearchParams({ details: "1" });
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
        cache.invalidateQueries({ queryKey: ["stitching-order", id] }),
        cache.invalidateQueries({ queryKey: ["customers"] }),
      ]);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-semibold">Tailoring orders</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {status === "board"
              ? "Past the delivery date, due today, this week, and ready for pickup."
              : status === "overdue"
                ? "Pending and trial orders whose delivery date has passed."
                : "Find orders, review measurements, and track deliveries."}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isAdmin ? (
            <Button asChild variant="outline">
              <Link to="/admin/settings">Tailoring settings</Link>
            </Button>
          ) : null}
          {status === "board" ? null : (
            <ExportExcelButton
              filename="stitching-orders"
              load={async () => {
                const params = new URLSearchParams({ export: "1" });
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
                    name: "Orders",
                    columns: [
                      "Order",
                      "Bag",
                      "Customer",
                      "Phone",
                      "Garment",
                      "Ordered",
                      "Delivery",
                      "Status",
                      "Amount",
                    ],
                    rows: data.orders.map((order) => [
                      order.orderNo,
                      order.bagNo ?? "",
                      order.customerName,
                      order.customerPhone,
                      order.productName,
                      order.orderedOn,
                      order.deliveryOn ?? "",
                      order.status,
                      order.amount,
                    ]),
                  },
                ];
              }}
            />
          )}
          <Button className="rounded-full" onClick={() => onOpen("new")}>
            New tailoring order
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2" aria-label="Tailoring views">
        {(
          [
            ["", "All orders"],
            ["today", "Due today"],
            ["week", "Due this week"],
            ["READY", "Ready for pickup"],
            ["overdue", "Overdue"],
            ["board", "Board"],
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
      {status !== "board" ? (
        <div className="flex flex-wrap items-end gap-3 rounded-xl border bg-card p-3">
          <label className="text-xs font-medium">
            Date to filter
            <select
              className="mt-1 block h-9 rounded-md border bg-background px-2 text-sm"
              value={dateMode}
              onChange={(event) => {
                setDateMode(event.target.value === "ordered" ? "ordered" : "due");
                setPage(1);
              }}
            >
              <option value="due">Due date</option>
              <option value="ordered">Order date</option>
            </select>
          </label>
          <label className="text-xs font-medium">
            Date
            <Input
              className="mt-1"
              type="date"
              value={date}
              onChange={(event) => {
                setDate(event.target.value);
                setMonth("");
                setPage(1);
              }}
            />
          </label>
          <label className="text-xs font-medium">
            Month
            <Input
              className="mt-1"
              type="month"
              value={month}
              onChange={(event) => {
                setMonth(event.target.value);
                setDate("");
                setPage(1);
              }}
            />
          </label>
          {month || date ? (
            <Button
              size="sm"
              type="button"
              variant="ghost"
              onClick={() => {
                setMonth("");
                setDate("");
                setPage(1);
              }}
            >
              Clear dates
            </Button>
          ) : null}
        </div>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Input
          value={q}
          onChange={(event) => {
            setQ(event.target.value);
            setPage(1);
          }}
          aria-label="Search tailoring orders"
          placeholder="Order, bag or customer"
          className="w-64"
        />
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
            <SelectItem value="board">Board</SelectItem>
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
                    : { column: "ordered_on", direction: value === "asc" ? "asc" : "desc" },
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
      {orders.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {orders.error instanceof Error ? (
        <p className="text-sm text-destructive">{orders.error.message}</p>
      ) : null}
      {status === "board" ? <StitchingBoard onOpen={onOpen} /> : null}
      {status !== "board" && !orders.isLoading && rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No orders yet.</p>
      ) : null}
      {status === "board" ? null : (
        <ListFooter
          page={page}
          total={orders.data?.total ?? 0}
          shown={rows.length}
          onPage={setPage}
        />
      )}
      {status !== "board" && rows.length > 0 ? (
        <div className="rounded-2xl border border-border bg-card">
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow>
                {sortHeader("Order", "order_no")}
                {sortHeader("Customer", "customer")}
                <TableHead>Tailor</TableHead>
                <TableHead>Due</TableHead>
                <TableHead>Charge</TableHead>
                <TableHead>Billing</TableHead>
                {sortHeader("Status", "status")}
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
                        onClick={() => onOpen(order.id)}
                      >
                        {order.productName || "Tailoring"}
                      </button>
                      <p className="text-xs text-muted-foreground">
                        {order.orderNo}
                        {order.bagNo ? ` · Bag ${order.bagNo}` : ""}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        Ordered {slashDate(order.orderedOn)}
                      </p>
                    </TableCell>
                    <TableCell>
                      <Link
                        to="/admin/customers/$customerId"
                        params={{ customerId: order.customerId }}
                        className="font-medium hover:underline"
                      >
                        {customerNameLines(order.customerName).join(" / ") || "Customer"}
                      </Link>
                      {order.customerPhone ? (
                        <p className="text-xs text-muted-foreground">{order.customerPhone}</p>
                      ) : null}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {details ? (details.tailorName ?? "Unassigned") : "—"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      {order.deliveryOn ? slashDate(order.deliveryOn) : "—"}
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">
                      {formatRupees(order.amount)}
                    </TableCell>
                    <TableCell>
                      {details?.bill ? (
                        <a
                          className="whitespace-nowrap rounded-md bg-emerald-500/10 px-2 py-1 text-xs font-medium hover:underline"
                          href={`/admin/sales?bill=${encodeURIComponent(details.bill.id)}`}
                        >
                          Bill {details.bill.billNo}
                        </a>
                      ) : details?.billingEnabled && order.amount > 0 ? (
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
                    <TableCell className="text-right">
                      <Button variant="ghost" size="sm" onClick={() => onOpen(order.id)}>
                        Open
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      ) : null}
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
  onBack,
  onCreated,
}: {
  id: string | null;
  initialCustomerId: string | null;
  onBack: () => void;
  onCreated: (id: string) => void;
}) {
  const queryClient = useQueryClient();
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
    enabled: Boolean(id),
    queryFn: () =>
      apiFetch<{ billing: TailoringBilling | null }>(`/api/stitching-orders/${id}/billing`),
  });
  const billing = workflow.data?.billing;
  const tailors = useQuery({
    queryKey: ["tailor-options"],
    queryFn: () => apiFetch<{ tailors: TailorOption[] }>("/api/stitching-orders/tailors"),
  });
  const [assignmentOverride, setAssignmentOverride] = useState<string | null | undefined>(
    undefined,
  );
  const tailorId =
    assignmentOverride === undefined ? (billing?.tailorId ?? null) : assignmentOverride;
  const order = existing.data?.order;
  const processOptions = useQuery({
    queryKey: ["settings"],
    queryFn: () => apiFetch<{ processes: StitchingProcess[] }>("/api/settings"),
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
  const [customerId, setCustomerId] = useState("");
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [initialCustomerUsed, setInitialCustomerUsed] = useState(false);
  const [productId, setProductId] = useState("");
  const [bagNo, setBagNo] = useState("");
  const [orderedOn, setOrderedOn] = useState(localToday());
  const [deliveryOn, setDeliveryOn] = useState("");
  const [status, setStatus] = useState<StitchingStatus>("PENDING");
  const [amount, setAmount] = useState("0");
  const [measurements, setMeasurements] = useState<StitchingMeasurement[]>([
    { label: "", value: "" },
  ]);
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
  const family = useFamilyMeasurements(customerId);
  const availableProfiles =
    family.data?.profiles.filter((profile) => profile.productId === productId) ?? [];
  const reusable = cards.data?.cards.find((card) => card.productId === productId);
  function printCopy(next: "customer" | "office") {
    if (!order) return;
    const body = next === "customer" ? customerCopyHtml(order) : officeCopyHtml(order);
    if (!printStitchingSlipInSameTab(body)) toast.error("Could not prepare the printout.");
  }
  const [seen, setSeen] = useState<string | null>(null);
  const savedMeasurements = order?.measurements.length
    ? order.measurements
    : [{ label: "", value: "" }];
  const orderDirty = order
    ? customerId !== order.customerId ||
      productId !== order.productId ||
      bagNo !== (order.bagNo ?? "") ||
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
      deliveryOn.length > 0 ||
      amount !== "0" ||
      description !== "" ||
      processes.length > 0 ||
      measurements.some((row) => row.label.trim().length > 0 || row.value.trim().length > 0);
  useUnsavedWork(
    id ? `stitch-${id}` : "stitch-new",
    orderDirty || assignmentOverride !== undefined,
  );
  const mode = id ?? "new";
  if (order && seen !== order.id) {
    setSeen(order.id);
    setCustomerId(order.customerId);
    setCustomerName(order.customerName);
    setCustomerPhone(order.customerPhone);
    setProductId(order.productId);
    setBagNo(order.bagNo ?? "");
    setOrderedOn(order.orderedOn);
    setDeliveryOn(order.deliveryOn ?? "");
    setStatus(order.status);
    setAmount(String(order.amount));
    setDescription(order.description ?? "");
    setProcesses(order.processes ?? []);
    setMeasurements(order.measurements.length ? order.measurements : [{ label: "", value: "" }]);
  }
  const customers = useQuery({
    queryKey: ["customers", "stitching", customerQuery],
    enabled: !id,
    queryFn: () => {
      const params = new URLSearchParams();
      if (customerQuery.trim()) params.set("q", customerQuery.trim());
      const suffix = params.size ? `?${params.toString()}` : "";
      return apiFetch<{ customers: Customer[] }>(`/api/customers${suffix}`);
    },
  });

  const save = useMutation({
    mutationFn: () => {
      const value = Number(amount);
      if (!customerId) throw new Error("Choose a customer.");
      if (!Number.isFinite(value)) throw new Error("Enter an amount.");
      const body = JSON.stringify({
        customerId,
        productId,
        bagNo,
        orderedOn,
        deliveryOn,
        status,
        amount: value,
        description: description || null,
        processes,
        measurements,
        ...(assignmentOverride !== undefined ? { tailorId: assignmentOverride } : {}),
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
      if (assignmentOverride !== undefined && billing) {
        queryClient.setQueryData(["stitching-billing", id], {
          billing: { ...billing, tailorId: assignmentOverride },
        });
      }
      setAssignmentOverride(undefined);
      void queryClient.invalidateQueries({ queryKey: ["stitching-orders"] });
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
      onBack();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  function copyMeasurements(previous: StitchingMeasurement[]) {
    if (
      measurements.some((row) => row.value.trim()) &&
      !window.confirm("Replace the measurement values entered on this order?")
    )
      return;
    const key = (label: string) => label.trim().toLowerCase();
    const prior = new Map(previous.map(({ label, value }) => [key(label), value]));
    const currentFields = new Set(measurements.map(({ label }) => key(label)));
    setMeasurements([
      ...measurements
        .filter(({ label }) => prior.has(key(label)))
        .map(({ label }) => ({ label, value: prior.get(key(label)) ?? "" })),
      ...previous.filter(({ label }) => !currentFields.has(key(label))),
    ]);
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
    const product = products.data?.products.find((item) => item.id === nextId);
    setMeasurements(
      product?.measurements.length
        ? product.measurements.map((field) => ({ label: field.label, value: "" }))
        : [{ label: "", value: "" }],
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-8 p-6 md:p-10">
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
            <Field label="Find customer" id="stitch-customer-search">
              <Input
                id="stitch-customer-search"
                value={customerQuery}
                onChange={(event) => setCustomerQuery(event.target.value)}
                placeholder="Name, phone or book no."
              />
            </Field>
            {customerId ? (
              <p className="text-sm font-medium">Selected customer · {customerName}</p>
            ) : null}
            {preselected.isError ? (
              <p className="text-sm text-destructive">
                Could not load the linked customer. Use search to choose a card.
              </p>
            ) : null}
            <div className="max-h-40 space-y-1 overflow-auto">
              {(customers.data?.customers ?? []).map((customer) => (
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
          <Field label="Garment" id="stitch-product">
            <Select {...(productId ? { value: productId } : {})} onValueChange={chooseProduct}>
              <SelectTrigger id="stitch-product">
                <SelectValue placeholder="Choose" />
              </SelectTrigger>
              <SelectContent>
                {(products.data?.products ?? []).map((product) => (
                  <SelectItem key={product.id} value={product.id}>
                    {product.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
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
          <Field label="Amount" id="stitch-amount">
            <Input
              id="stitch-amount"
              readOnly={Boolean(billing?.bill)}
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              required
            />
          </Field>
          <Field label="Date" id="stitch-date">
            <Input
              id="stitch-date"
              type="date"
              value={orderedOn}
              onChange={(event) => setOrderedOn(event.target.value)}
              required
            />
          </Field>
          <Field label="Delivery" id="stitch-delivery">
            <Input
              id="stitch-delivery"
              type="date"
              value={deliveryOn}
              onChange={(event) => setDeliveryOn(event.target.value)}
            />
          </Field>
        </div>
        <Field label="Status" id="stitch-status">
          <Select value={status} onValueChange={(value) => setStatus(value as StitchingStatus)}>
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
        <Field label="Assigned tailor (optional)" id="stitch-tailor">
          <select
            id="stitch-tailor"
            className="block h-9 w-full rounded-md border bg-background px-2"
            value={tailorId ?? ""}
            disabled={tailors.isPending || tailors.isError || save.isPending}
            onChange={(event) => setAssignmentOverride(event.target.value || null)}
          >
            <option value="">Unassigned</option>
            {tailorId && !tailors.data?.tailors.some(({ id }) => id === tailorId) ? (
              <option value={tailorId}>Previously assigned tailor</option>
            ) : null}
            {tailors.data?.tailors.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
          {tailors.data?.tailors.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Add someone to the Tailoring department in Team to assign orders.
            </p>
          ) : null}
          {tailors.error ? (
            <p role="alert" className="text-sm text-destructive">
              {tailors.error.message}
            </p>
          ) : null}
        </Field>
        <fieldset className="space-y-2">
          <legend className="text-lg font-semibold">Process</legend>
          {processOptions.isLoading ? <p>Loading processes…</p> : null}
          {processOptions.isError ? <p role="alert">Could not load the process options.</p> : null}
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
                    onClick={() => copyMeasurements(profile.measurements)}
                  >
                    Use {profile.personName}'s measurements
                  </Button>
                ))}
              </div>
            </section>
          ) : null}
          {reusable ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card p-3">
              <p className="text-sm">Previous measurements from order {reusable.orderNo}</p>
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
            <h2 className="text-lg font-semibold">Measurements</h2>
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
                onClick={() => setMeasurements((current) => [...current, { label: "", value: "" }])}
              >
                Add row
              </Button>
            </div>
          </div>
          {measurements.map((row, index) => (
            <div key={index} className="grid grid-cols-2 gap-3">
              <Input
                aria-label={`Measurement ${index + 1} name`}
                value={row.label}
                placeholder="FRONT NECK"
                maxLength={40}
                onChange={(event) =>
                  updateRow(setMeasurements, index, { label: event.target.value })
                }
              />
              <Input
                aria-label={`Measurement ${index + 1} value`}
                value={row.value}
                placeholder="36+4"
                maxLength={40}
                onChange={(event) =>
                  updateRow(setMeasurements, index, { value: event.target.value })
                }
              />
            </div>
          ))}
        </div>
        <div className="flex flex-wrap gap-3">
          <Button type="submit" className="rounded-full" disabled={save.isPending}>
            {save.isPending ? "Saving…" : id ? "Save" : "Add order"}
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

function customerCopyHtml(order: StitchingOrder): string {
  return `<table><tbody>${shopHeading()}<tr><th class="center" colspan="2"><h4>CUSTOMER STITCHING ORDER COPY</h4></th></tr>${slipRow("ORDER NO.", order.orderNo)}${slipRow("DATE", legacyDate(order.orderedOn))}${slipRow("NAME", order.customerName)}${slipRow("MOBILE NO.", order.customerPhone)}${slipRow("PRODUCT", garmentName(order.productName))}${slipRow("EXPECTED RETURN DATE", order.deliveryOn ? legacyDate(order.deliveryOn) : "")}${slipRow("AMOUNT", plainAmount(order.amount))}<tr><th colspan="2"><h4>NOTE : <br>1. Any complaint for goods should be made within 3 days.<br>2. We are not responsible for any damage or colour fades.<br>3. Amount may vary as per the execution duration.</h4></th></tr></tbody></table>`;
}

function officeCopyHtml(order: StitchingOrder): string {
  const processes = (order.processes ?? [])
    .map(
      (process, index) =>
        `<tr><td><h4>${index + 1}</h4></td><td><h4>${escapePrint(process)}</h4></td></tr>`,
    )
    .join("");
  const measurements = order.measurements
    .filter((row) => row.label.trim() || row.value.trim())
    .map(
      (row, index) =>
        `<tr><td><h4>${index + 1}</h4></td><td><h4>${escapePrint(row.label)}</h4></td><td><h4>${escapePrint(row.value)}</h4></td></tr>`,
    )
    .join("");
  return `<table><tbody>${shopHeading(false)}<tr><th class="center" colspan="2"><h4>STITCHING ORDER COPY</h4></th></tr>${slipRow("ORDER NO.", order.orderNo)}${slipRow("DATE", legacyDate(order.orderedOn))}${slipRow("EXPECTED DATE", order.deliveryOn ? legacyDate(order.deliveryOn) : "")}${slipRow("NAME", order.customerName)}${slipRow("PRODUCT", garmentName(order.productName))}${slipRow("DESCRIPTION", order.description ?? "")}</tbody></table><table><thead><tr><th colspan="2"><h4>PROCESS DETAILS</h4></th></tr><tr><th><h4>SL.NO.</h4></th><th><h4>PROCESS</h4></th></tr></thead><tbody>${processes}</tbody></table><table><thead><tr><th colspan="3"><h4>MEASUREMENT DETAILS</h4></th></tr><tr><th><h4>SL.NO.</h4></th><th><h4>TITLE</h4></th><th><h4>MEASUREMENT</h4></th></tr></thead><tbody>${measurements}</tbody></table>`;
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
