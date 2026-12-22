import { History, Pencil } from "lucide-react";
import { CustomerDialog } from "@/components/app/CustomerDialog";
import { useEffect, useState } from "react";
import { createFileRoute, Link, useLocation } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import {
  isUnrecordedName,
  type CustomerHistory,
  type CustomerMeasurementCard,
} from "@/lib/customers";
import { formatRupees } from "@/lib/products";
import { billStatusLabel } from "@/lib/sales";
import { FamilyMeasurements } from "@/components/app/FamilyMeasurements";
import { ListFooter } from "@/components/app/ListFooter";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { DeskTable, PhoneCard, PhoneCards } from "@/components/app/PhoneList";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

export const Route = createFileRoute("/_authenticated/admin/customers/$customerId")({
  head: () => ({
    meta: [
      { title: "Customer — Ladies Collections" },
      { name: "description", content: "Bills, payments and stitching for one customer." },
    ],
  }),
  component: CustomerHistoryPage,
});

function CustomerHistoryPage() {
  const { customerId } = Route.useParams();
  const hash = useLocation({ select: (location) => location.hash });
  const cache = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [billPage, setBillPage] = useState(1);
  const [orderPage, setOrderPage] = useState(1);
  const history = useQuery({
    queryKey: ["customer-history", customerId, billPage, orderPage],
    queryFn: () =>
      apiFetch<CustomerHistory>(
        `/api/customers/${customerId}/history?billsPage=${billPage}&ordersPage=${orderPage}`,
      ),
  });
  const measurements = useQuery({
    queryKey: ["customer-measurement-cards", customerId],
    enabled: !!history.data,
    queryFn: () =>
      apiFetch<{ cards: CustomerMeasurementCard[] }>(
        `/api/customers/${customerId}/measurement-cards`,
      ),
  });
  const data = history.data;
  const customer = data?.customer;
  useEffect(() => {
    if (customer?.id && hash === "customer-history")
      document.getElementById("customer-history")?.scrollIntoView();
  }, [customer?.id, hash]);
  const initials = customer?.name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();

  return (
    <div className="mx-auto max-w-[100rem] space-y-8 p-4 md:p-10">
      <div>
        <Button variant="outline" className="mb-4 rounded-full" asChild>
          <Link to="/admin/customers">Customers</Link>
        </Button>
        <div className="space-y-3">
          <h1 className="text-3xl font-semibold md:text-4xl">{customer?.name ?? "Customer"}</h1>
          {customer ? (
            <div className="flex flex-wrap items-center gap-3">
              {!isUnrecordedName(customer.name) ? (
                <>
                  <Button asChild className="rounded-full">
                    <a href={`/admin/sales?view=new&customer=${encodeURIComponent(customer.id)}`}>
                      New invoice
                    </a>
                  </Button>
                  <Button asChild variant="outline" className="rounded-full">
                    <a
                      href={`/admin/stitching?order=new&customer=${encodeURIComponent(customer.id)}`}
                    >
                      New tailoring order
                    </a>
                  </Button>
                </>
              ) : null}
              <Button asChild variant="outline" className="rounded-full">
                <a href="#customer-history">
                  <History aria-hidden /> History
                </a>
              </Button>
              <ExportExcelButton
                filename="customer-history"
                load={async () => {
                  const full = await apiFetch<CustomerHistory>(
                    `/api/customers/${customer.id}/history?export=1`,
                  );
                  return [
                    {
                      name: "Bills",
                      columns: [
                        "Bill no.",
                        "Date",
                        "Net",
                        "Collected",
                        "Return credit",
                        "Historical paid correction",
                        "Balance",
                        "Refund or credit due",
                        "Status",
                      ],
                      rows: full.bills.map((bill) => [
                        bill.billNo,
                        bill.billedOn,
                        bill.total,
                        bill.collected,
                        bill.returnCredit,
                        bill.historicalPaidAmount ?? 0,
                        bill.balance,
                        bill.refundDue,
                        billStatusLabel(bill.status),
                      ]),
                    },
                    {
                      name: "Bill lines",
                      columns: ["Bill no.", "Date", "Inventory no.", "Product", "Qty", "Amount"],
                      rows: full.bills.flatMap((bill) =>
                        bill.lines.map((line) => [
                          bill.billNo,
                          bill.billedOn,
                          line.inventoryNo,
                          line.productName,
                          line.quantity,
                          line.amount,
                        ]),
                      ),
                    },
                    {
                      name: "Orders",
                      columns: [
                        "Order",
                        "Bag",
                        "Garment",
                        "Ordered",
                        "Delivery",
                        "Status",
                        "Amount",
                      ],
                      rows: full.orders.map((order) => [
                        order.orderNo,
                        order.bagNo ?? "",
                        order.garment,
                        order.orderedOn,
                        order.deliveryOn ?? "",
                        order.customerRecord ? "Customer record" : order.status,
                        order.amount,
                      ]),
                    },
                  ];
                }}
              />
            </div>
          ) : null}
        </div>
      </div>
      {history.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {history.error instanceof Error ? (
        <p className="text-sm text-destructive">{history.error.message}</p>
      ) : null}
      {data ? (
        <>
          <div className="grid gap-4 lg:grid-cols-[minmax(14rem,1fr)_3fr]">
            <section
              aria-label="Customer details"
              className="space-y-4 rounded-2xl border bg-card p-5"
            >
              <div className="flex items-center gap-3">
                <span
                  aria-hidden
                  className="grid size-10 shrink-0 place-items-center rounded-full bg-primary/15 font-semibold text-primary"
                >
                  {initials}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="break-words font-semibold">{data.customer.name}</p>
                  {data.customer.bookNo ? (
                    <p className="text-xs text-muted-foreground">Book {data.customer.bookNo}</p>
                  ) : null}
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Edit customer details"
                  onClick={() => setEditing(true)}
                >
                  <Pencil aria-hidden />
                </Button>
              </div>
              <dl className="grid gap-2 border-t pt-3 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">Phone</dt>
                  <dd>{data.customer.phone || "—"}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Address</dt>
                  <dd className="break-words">{data.customer.address || "—"}</dd>
                </div>
              </dl>
            </section>
            <div className="grid content-start grid-cols-2 gap-4 xl:grid-cols-4">
              <Summary label="Bills" value={String(data.billTotal)} />
              <Summary label="Billed" value={formatRupees(data.billed)} />
              <Summary label="Collected" value={formatRupees(data.collected)} />
              <Summary
                label="Outstanding balance"
                value={data.activity ? formatRupees(data.activity.outstandingBalance) : "—"}
                note="From bills with a remaining balance"
              />
              <Summary
                label="Bills due"
                value={data.activity ? String(data.activity.dueBillCount) : "—"}
                note="Bills with an amount remaining"
              />
              <Summary
                label="Billed visit days"
                value={data.activity ? String(data.activity.purchaseDays) : "—"}
              />
              <Summary
                label="First purchase"
                value={data.activity?.firstPurchase?.split("-").reverse().join("-") ?? "—"}
              />
              <Summary
                label="Last purchase"
                value={data.activity?.lastPurchase?.split("-").reverse().join("-") ?? "—"}
              />
              <Summary
                label="Distinct products bought"
                value={data.activity?.productsBought?.toString() ?? "—"}
              />
              <Summary
                label="Recorded returns"
                value={
                  data.activity?.recordedReturns != null
                    ? formatRupees(data.activity.recordedReturns)
                    : "—"
                }
              />
              <Summary
                label="Store credit"
                value="Not tracked"
                note="There is no separate customer credit ledger"
              />
              {data.activity?.tailoringOrders ? (
                <Summary
                  label="Tailoring orders"
                  value={`${data.activity.tailoringOrders.total} · ${data.activity.tailoringOrders.open} open`}
                />
              ) : (
                <Summary label="Tailoring records and orders" value={String(data.orderTotal)} />
              )}
            </div>
          </div>
          <FamilyMeasurements key={customerId} customerId={customerId} />
          <section className="space-y-3">
            <h2 className="font-semibold">Measurements on file</h2>
            <p className="text-sm text-muted-foreground">
              Latest saved measurements for each person and garment.
            </p>
            {measurements.isLoading ? (
              <p role="status" className="text-sm">
                Loading measurements…
              </p>
            ) : null}
            {measurements.error ? (
              <p role="alert" className="text-sm text-destructive">
                {measurements.error.message}
              </p>
            ) : null}
            {measurements.data?.cards.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No measurements saved for this customer.
              </p>
            ) : null}
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {measurements.data?.cards.map((card) => (
                <article key={card.id} className="rounded-xl border bg-card p-4">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-semibold">
                        {card.personName ? `${card.personName} · ${card.garment}` : card.garment}
                      </h3>
                      <p className="text-xs text-muted-foreground">{slashDate(card.orderedOn)}</p>
                    </div>
                    <a
                      className="text-sm text-primary hover:underline"
                      href={`/admin/stitching?order=${encodeURIComponent(card.id)}`}
                    >
                      Reference {card.orderNo}
                    </a>
                  </div>
                  <dl className="grid grid-cols-2 gap-2">
                    {card.measurements.map(({ label, value }, index) => (
                      <div key={`${label}-${index}`} className="min-w-0 rounded-md bg-muted/60 p-2">
                        <dt className="break-words text-xs text-muted-foreground">{label}</dt>
                        <dd className="break-words text-sm font-medium">{value}</dd>
                      </div>
                    ))}
                  </dl>
                </article>
              ))}
            </div>
          </section>
          <section id="customer-history" className="scroll-mt-20 space-y-4">
            <h2 className="text-2xl font-semibold">Bills</h2>
            {data.bills.length === 0 ? (
              <p className="text-sm text-muted-foreground">No bills yet.</p>
            ) : null}
            {data.bills.map((bill) => (
              <article key={bill.id} className="rounded-2xl border border-border bg-card p-4">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <p className="font-medium">
                    <a href={`/admin/sales?bill=${bill.id}`} className="hover:underline">
                      {bill.billNo}
                    </a>{" "}
                    · {bill.billedOn}
                  </p>
                  <p className="text-sm text-muted-foreground">
                    {formatRupees(bill.total)} · collected {formatRupees(bill.collected)} · balance{" "}
                    {formatRupees(bill.balance)}
                    {bill.returnCredit > 0
                      ? ` · Return credit ${formatRupees(bill.returnCredit)}`
                      : ""}
                    {bill.historicallyPaid
                      ? ` · Historical paid correction ${formatRupees(bill.historicalPaidAmount ?? 0)}`
                      : ""}
                    {bill.refundDue > 0
                      ? ` · Refund or credit due ${formatRupees(bill.refundDue)}`
                      : ""}{" "}
                    · <span>{billStatusLabel(bill.status)}</span>
                  </p>
                </div>
                {bill.lines.length > 0 ? (
                  <>
                    <PhoneCards>
                      {bill.lines.map((line, index) => (
                        <PhoneCard
                          key={`${line.inventoryNo}-${index}`}
                          title={line.productName || line.inventoryNo}
                          detail={`${line.inventoryNo} · qty ${formatQty(line.quantity)} · ${formatRupees(line.amount)}`}
                        />
                      ))}
                    </PhoneCards>
                    <DeskTable>
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>Inventory no.</TableHead>
                            <TableHead>Product</TableHead>
                            <TableHead>Qty</TableHead>
                            <TableHead>Amount</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {bill.lines.map((line, index) => (
                            <TableRow key={`${line.inventoryNo}-${index}`}>
                              <TableCell className="whitespace-nowrap font-mono text-sm">
                                {line.inventoryNo}
                              </TableCell>
                              <TableCell>{line.productName || "—"}</TableCell>
                              <TableCell>{formatQty(line.quantity)}</TableCell>
                              <TableCell>{formatRupees(line.amount)}</TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </DeskTable>
                  </>
                ) : (
                  <p className="mt-3 text-sm text-muted-foreground">No lines on this bill.</p>
                )}
                {bill.payments.map((payment, index) => (
                  <p
                    key={`${payment.paidOn}-${index}`}
                    className="mt-2 text-sm text-muted-foreground"
                  >
                    {payment.mode === "PENDING"
                      ? `Pending until ${slashDate(payment.paidOn)}`
                      : `Paid ${payment.paidOn}`}{" "}
                    · {payment.mode ?? "Not recorded"} · {formatRupees(payment.amount)}
                  </p>
                ))}
              </article>
            ))}
            <ListFooter
              page={billPage}
              total={data.billTotal}
              shown={data.bills.length}
              onPage={setBillPage}
            />
          </section>
          <section className="space-y-4">
            <h2 className="text-2xl font-semibold">Tailoring history</h2>
            {data.orders.length === 0 ? (
              <p className="text-sm text-muted-foreground">No tailoring records yet.</p>
            ) : null}
            {data.orders.length > 0 ? (
              <>
                <PhoneCards>
                  {data.orders.map((order) => (
                    <PhoneCard
                      key={order.id}
                      title={`${order.orderNo} · ${order.garment || "Order"}`}
                      detail={`Bag ${order.bagNo || "—"} · ordered ${order.orderedOn} · delivery ${order.deliveryOn || "—"} · ${order.customerRecord ? "Customer record" : order.status} · ${formatRupees(order.amount)}`}
                    />
                  ))}
                </PhoneCards>
                <DeskTable>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Order</TableHead>
                        <TableHead>Bag</TableHead>
                        <TableHead>Garment</TableHead>
                        <TableHead>Ordered</TableHead>
                        <TableHead>Delivery</TableHead>
                        <TableHead>Status</TableHead>
                        <TableHead>Amount</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.orders.map((order) => (
                        <TableRow key={order.id}>
                          <TableCell className="font-medium">
                            <a
                              className="text-primary hover:underline"
                              href={`/admin/stitching?order=${encodeURIComponent(order.id)}`}
                            >
                              {order.orderNo}
                            </a>
                          </TableCell>
                          <TableCell>{order.bagNo || "—"}</TableCell>
                          <TableCell>{order.garment || "—"}</TableCell>
                          <TableCell>{order.orderedOn}</TableCell>
                          <TableCell>{order.deliveryOn || "—"}</TableCell>
                          <TableCell>
                            {order.customerRecord ? "Customer record" : order.status}
                          </TableCell>
                          <TableCell>{formatRupees(order.amount)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </DeskTable>
              </>
            ) : null}
            <ListFooter
              page={orderPage}
              total={data.orderTotal}
              shown={data.orders.length}
              onPage={setOrderPage}
            />
          </section>
        </>
      ) : null}
      {editing && customer ? (
        <CustomerDialog
          open
          customer={customer}
          onOpenChange={setEditing}
          onSaved={() => {
            setEditing(false);
            void cache.invalidateQueries({ queryKey: ["customer-history", customerId] });
            void cache.invalidateQueries({ queryKey: ["customers"] });
          }}
        />
      ) : null}
    </div>
  );
}

function Summary({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-2xl border border-border bg-card p-5">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-2 text-2xl font-semibold tabular-nums">{value}</p>
      {note ? <p className="mt-1 text-xs text-muted-foreground">{note}</p> : null}
    </div>
  );
}

function formatQty(value: number): string {
  return new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 }).format(value);
}

function slashDate(value: string): string {
  const [year, month, date] = value.split("-");
  return `${date}/${month}/${year}`;
}
