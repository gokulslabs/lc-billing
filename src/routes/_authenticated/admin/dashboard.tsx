import { useState, type ReactNode } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, ChartNoAxesCombined, IndianRupee, Receipt, Wallet } from "lucide-react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { Button } from "@/components/ui/button";
import { useResolvedStaffAccess } from "@/hooks/use-staff-access";
import { apiFetch } from "@/lib/api";
import type { DashboardStats } from "@/lib/dashboard";
import { expensesByCategory, type ExpenseRecord } from "@/lib/expenses";
import { formatRupees } from "@/lib/products";
import type { ReportAnalytics } from "@/lib/report-analytics";
import { paymentModeLabel, shopToday } from "@/lib/sales";
import type { StitchingOrder } from "@/lib/stitching";

export const Route = createFileRoute("/_authenticated/admin/dashboard")({
  head: () => ({ meta: [{ title: "Store overview — Ladies Collections" }] }),
  component: Dashboard,
});

type SalesDetails = {
  groups: { name: string; net_sales: number }[];
  bills: { id: string; bill_no: string; customer_name: string; billed_on: string; net: number }[];
  methods: { method: string; amount: number }[];
};
type Board = Record<"today" | "week" | "ready", { orders: StitchingOrder[] }>;
type StockSummary = { products: { code: string; name: string; quantity: number }[]; total: number };
type ChartValue = { name: string; value: number };

const monthNames = Array.from({ length: 12 }, (_, month) =>
  new Intl.DateTimeFormat("en-IN", { month: "long", timeZone: "UTC" }).format(
    new Date(Date.UTC(2000, month, 1)),
  ),
);
const shortDate = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});
const number = new Intl.NumberFormat("en-IN");
const compact = new Intl.NumberFormat("en-IN", { notation: "compact", maximumFractionDigits: 1 });
const chartColors = ["#a93867", "#e67ca0", "#654688", "#397870", "#a76226", "#776372"];
const overviewPieColors = ["#2875d0", "#ec5a2a", "#149b69", "#e9a900", "#e25491", "#686873"];
const panelClass = "min-w-0 rounded-xl border border-border bg-card p-4 md:p-5";

function Panel({
  title,
  subtitle,
  action,
  children,
}: {
  title: string;
  subtitle?: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className={panelClass}>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">{title}</h2>
          {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}

function PanelLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      className="flex shrink-0 items-center gap-1 text-sm font-medium text-primary hover:underline"
    >
      {children} <ArrowUpRight aria-hidden className="size-3.5" />
    </a>
  );
}

function DataState({
  query,
  empty,
  children,
}: {
  query: { isPending: boolean; isError: boolean; isEnabled: boolean };
  empty?: string | undefined;
  children: ReactNode;
}) {
  if (!query.isEnabled) return <p className="text-sm text-muted-foreground">Access restricted.</p>;
  if (query.isPending)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        Loading…
      </p>
    );
  if (query.isError)
    return (
      <p role="alert" className="text-sm text-destructive">
        Could not load this section.
      </p>
    );
  if (empty) return <p className="text-sm text-muted-foreground">{empty}</p>;
  return children;
}

function Breakdown({
  title,
  data,
  query,
  currency = false,
}: {
  title: string;
  data: ChartValue[];
  query: { isPending: boolean; isError: boolean; isEnabled: boolean };
  currency?: boolean;
}) {
  const ranked = data.filter(({ value }) => value > 0).sort((a, b) => b.value - a.value);
  const slices = ranked.slice(0, 5);
  if (ranked.length > 5)
    slices.push({
      name: "All other entries",
      value: ranked.slice(5).reduce((sum, row) => sum + row.value, 0),
    });
  const format = currency ? formatRupees : number.format;
  return (
    <Panel title={title}>
      <DataState
        query={query}
        empty={slices.length ? undefined : "No positive totals in this period."}
      >
        <div className="grid items-center gap-3 sm:grid-cols-[minmax(8rem,2fr)_3fr]">
          <div className="h-36" aria-hidden="true">
            <ResponsiveContainer>
              <PieChart>
                <Pie
                  data={slices}
                  dataKey="value"
                  nameKey="name"
                  innerRadius="52%"
                  outerRadius="83%"
                  paddingAngle={2}
                  isAnimationActive={false}
                >
                  {slices.map((row, index) => (
                    <Cell
                      key={row.name}
                      fill={overviewPieColors[index % overviewPieColors.length]}
                      stroke="none"
                    />
                  ))}
                </Pie>
              </PieChart>
            </ResponsiveContainer>
          </div>
          <ul className="space-y-2 text-sm">
            {slices.map((row, index) => (
              <li key={row.name} className="flex items-baseline gap-2">
                <span
                  className="size-2.5 shrink-0 rounded-full"
                  style={{
                    backgroundColor: overviewPieColors[index % overviewPieColors.length],
                  }}
                  aria-hidden
                />
                <span className="min-w-0 flex-1 break-words">{row.name}</span>
                <span className="shrink-0 font-medium tabular-nums">{format(row.value)}</span>
              </li>
            ))}
          </ul>
        </div>
      </DataState>
    </Panel>
  );
}

function Dashboard() {
  const access = useResolvedStaffAccess();
  if (!access.isAdmin && !access.moduleKeys.includes("dashboard")) return null;
  return <StoreOverview />;
}

function StoreOverview() {
  const access = useResolvedStaffAccess();
  const canSell = access.isAdmin || access.moduleKeys.includes("sales");
  const canSeeInventory = access.isAdmin || access.moduleKeys.includes("inventory");
  const canSeeReports = access.isAdmin || access.moduleKeys.includes("reports");
  const canSeeTailoring = access.isAdmin || access.moduleKeys.includes("stitching");
  const today = shopToday();
  const currentMonth = today.slice(0, 7);
  const [selection, setSelection] = useState(currentMonth);
  const year = Number(selection.slice(0, 4));
  const month = Number(selection.slice(5, 7));
  const currentYear = Number(currentMonth.slice(0, 4));
  const currentMonthNumber = Number(currentMonth.slice(5, 7));
  const from = `${selection}-01`;
  const to =
    selection === currentMonth
      ? today
      : new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  const range = `from=${from}&to=${to}`;
  const analytics = useQuery({
    enabled: canSeeReports,
    queryKey: ["report-analytics", from, to],
    queryFn: () => apiFetch<ReportAnalytics>(`/api/reports/analytics?${range}`),
  });
  const sales = useQuery({
    enabled: canSeeReports,
    queryKey: ["store-overview", "sales", from, to],
    queryFn: () =>
      // The dashboard only renders five recent bills; keep the response small.
      apiFetch<SalesDetails>(`/api/reports/advanced-analytics?${range}&section=sales&pageSize=5`),
  });
  const tailoring = useQuery({
    enabled: canSeeReports,
    queryKey: ["store-overview", "tailoring", from, to],
    queryFn: () =>
      apiFetch<{ garments: { garment: string; received: number }[] }>(
        `/api/reports/advanced-analytics?${range}&section=stitching&pageSize=1`,
      ),
  });
  const expenses = useQuery({
    enabled: access.isAdmin || access.moduleKeys.includes("expenses"),
    queryKey: ["store-overview", "expenses", from, to],
    queryFn: () => apiFetch<{ records: ExpenseRecord[] }>(`/api/expenses?${range}`),
  });
  const queue = useQuery({
    enabled: canSeeTailoring,
    queryKey: ["stitching-board"],
    queryFn: () => apiFetch<Board>("/api/stitching-orders/board"),
  });
  const stock = useQuery({
    queryKey: ["store-overview", "low-stock"],
    queryFn: () => apiFetch<StockSummary>("/api/dashboard/low-stock"),
  });

  const changeMonth = (nextYear: number, nextMonth: number) => {
    const next = `${nextYear}-${String(nextMonth).padStart(2, "0")}`;
    setSelection(next > currentMonth ? currentMonth : next);
  };
  const period = `${monthNames[month - 1]} ${year}`;
  const expenseGroups = expensesByCategory(expenses.data?.records ?? []);
  const expenseTotal = expenseGroups.reduce((sum, row) => sum + row.value, 0);
  const netSales = canSeeReports ? analytics.data?.summary.net_sales : undefined;
  const salesByDay = new Map(analytics.data?.trend.map(({ date, sales }) => [date, sales]));
  const salesTrend = Array.from({ length: Number(to.slice(8, 10)) }, (_, index) => {
    const day = new Date(Date.UTC(year, month - 1, index + 1));
    const date = day.toISOString().slice(0, 10);
    return { label: shortDate.format(day), sales: salesByDay.get(date) ?? 0 };
  });
  const figures = [
    { label: "Net sales", value: netSales, detail: "Billed after discounts", icon: IndianRupee },
    {
      label: "Recorded expenses",
      value: expenses.isEnabled && expenses.data ? expenseTotal : undefined,
      detail: "Cash and GPay / cheque ledger",
      icon: Wallet,
    },
    {
      label: "Sales less expenses",
      value:
        netSales != null && expenses.isEnabled && expenses.data
          ? netSales - expenseTotal
          : undefined,
      detail: "Net sales minus recorded expenses",
      icon: ChartNoAxesCombined,
    },
    {
      label: "Invoices",
      value: canSeeReports ? analytics.data?.summary.bill_count : undefined,
      detail: "Posted bills in this period",
      icon: Receipt,
      count: true,
    },
  ];
  const upcoming = queue.data
    ? [...queue.data.today.orders, ...queue.data.week.orders, ...queue.data.ready.orders].slice(
        0,
        3,
      )
    : [];
  const invoices = sales.data?.bills.slice(0, 5) ?? [];

  return (
    <div className="mx-auto max-w-[100rem] space-y-5 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="font-semibold">Store overview</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Sales, expenses, tailoring and stock at a glance.
          </p>
        </div>
        {canSell && (
          <Button asChild>
            <a href="/admin/sales?view=new">
              <Receipt aria-hidden /> New invoice
            </a>
          </Button>
        )}
      </header>

      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label="Overview month"
          value={month}
          onChange={(event) => changeMonth(year, Number(event.target.value))}
          className="h-9 rounded-md border border-input bg-card px-3 text-sm"
        >
          {monthNames.map((name, index) => (
            <option
              key={name}
              value={index + 1}
              disabled={year === currentYear && index + 1 > currentMonthNumber}
            >
              {name}
            </option>
          ))}
        </select>
        <select
          aria-label="Overview year"
          value={year}
          onChange={(event) => changeMonth(Number(event.target.value), month)}
          className="h-9 rounded-md border border-input bg-card px-3 text-sm"
        >
          {Array.from({ length: currentYear - 2024 }, (_, index) => currentYear - index).map(
            (option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ),
          )}
        </select>
        {selection === currentMonth ? (
          <span className="rounded-full bg-primary/10 px-3 py-1 text-xs font-medium text-primary">
            Current month
          </span>
        ) : (
          <Button variant="ghost" size="sm" onClick={() => setSelection(currentMonth)}>
            Back to current month
          </Button>
        )}
      </div>

      <section
        aria-label={`Figures for ${period}`}
        className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"
      >
        {figures.map(({ label, value, detail, icon: Icon, count }) => (
          <div key={label} className={panelClass}>
            <div className="flex items-center justify-between gap-2">
              <p className="text-sm font-medium">{label}</p>
              <span className="rounded-lg bg-primary/10 p-2 text-primary">
                <Icon aria-hidden className="size-4" />
              </span>
            </div>
            <p className="mt-2 text-2xl font-semibold tabular-nums">
              {value == null ? "—" : count ? number.format(value) : formatRupees(value)}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">{detail}</p>
          </div>
        ))}
      </section>
      {(analytics.isError || expenses.isError) && (
        <p role="alert" className="text-sm text-destructive">
          Some monthly totals could not be loaded.
        </p>
      )}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel title="Sales performance" subtitle={`Daily net sales in ${period}`}>
          <DataState
            query={analytics}
            empty={
              analytics.data?.summary.bill_count ? undefined : "No sales recorded for this period."
            }
          >
            <div className="h-60 min-w-0 overflow-clip">
              <ResponsiveContainer>
                <AreaChart
                  data={salesTrend}
                  margin={{ top: 8, right: 16, bottom: 0, left: 2 }}
                  accessibilityLayer
                >
                  <defs>
                    <linearGradient id="overview-sales-fill" x1="0" x2="0" y1="0" y2="1">
                      <stop offset="0%" stopColor={chartColors[0]} stopOpacity={0.32} />
                      <stop offset="100%" stopColor={chartColors[0]} stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid
                    vertical={false}
                    stroke="currentColor"
                    strokeOpacity={0.12}
                    strokeDasharray="4 4"
                  />
                  <XAxis
                    dataKey="label"
                    tickLine={false}
                    axisLine={false}
                    minTickGap={30}
                    tick={{ fontSize: 11 }}
                  />
                  <YAxis
                    tickLine={false}
                    axisLine={false}
                    width={57}
                    tick={{ fontSize: 11 }}
                    tickFormatter={(value: number) => `₹${compact.format(value)}`}
                  />
                  <Tooltip formatter={(value) => [formatRupees(Number(value)), "Net sales"]} />
                  <Area
                    type="monotone"
                    dataKey="sales"
                    stroke={chartColors[0]}
                    strokeWidth={2}
                    fill="url(#overview-sales-fill)"
                    isAnimationActive={false}
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          </DataState>
        </Panel>
        <Panel
          title="Tailoring queue"
          subtitle="Due in the next 7 days or ready for pickup"
          action={canSeeTailoring && <PanelLink href="/admin/stitching">View all</PanelLink>}
        >
          <DataState
            query={queue}
            empty={upcoming.length ? undefined : "No upcoming or ready orders."}
          >
            <ul className="divide-y">
              {upcoming.map((order) => (
                <li key={order.id}>
                  <a
                    href={`/admin/stitching?order=${order.id}`}
                    className="flex items-center justify-between gap-3 py-3 hover:text-primary"
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">
                        {order.productName || order.orderNo}
                      </span>
                      <span className="mt-1 block truncate text-xs text-muted-foreground">
                        {[
                          order.customerName,
                          order.deliveryOn && `Due ${shortDate.format(new Date(order.deliveryOn))}`,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                    <span className="shrink-0 rounded-full bg-muted px-2 py-1 text-xs capitalize">
                      {order.status.toLowerCase()}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </DataState>
        </Panel>
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Panel
          title="Recent invoices"
          subtitle={period}
          action={canSell && <PanelLink href="/admin/sales">View all</PanelLink>}
        >
          <DataState
            query={sales}
            empty={invoices.length ? undefined : "No invoices in this period."}
          >
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b text-xs text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-2 pr-3">
                      Invoice
                    </th>
                    <th scope="col" className="pr-3">
                      Customer
                    </th>
                    <th scope="col" className="pr-3">
                      Date
                    </th>
                    <th scope="col" className="text-right">
                      Net amount
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {invoices.map((bill) => (
                    <tr key={bill.id}>
                      <th scope="row" className="py-2.5 pr-3 font-medium">
                        <a
                          href={canSell ? `/admin/sales?bill=${bill.id}` : undefined}
                          className={canSell ? "text-primary hover:underline" : undefined}
                        >
                          {bill.bill_no}
                        </a>
                      </th>
                      <td className="pr-3">{bill.customer_name}</td>
                      <td className="whitespace-nowrap pr-3 text-muted-foreground">
                        {shortDate.format(new Date(bill.billed_on))}
                      </td>
                      <td className="whitespace-nowrap text-right tabular-nums">
                        {formatRupees(bill.net)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </DataState>
        </Panel>
        <Panel
          title="Low stock"
          subtitle="Current stock · 1–5 pieces per product"
          action={canSeeInventory && <PanelLink href="/admin/inventory">Inventory</PanelLink>}
        >
          <DataState
            query={stock}
            empty={stock.data?.products.length ? undefined : "No products in this stock range."}
          >
            <ul className="divide-y">
              {stock.data?.products.map((product) => (
                <li
                  key={product.code}
                  className="flex items-center justify-between gap-3 py-2.5 text-sm"
                >
                  <span className="min-w-0">
                    <a
                      className={
                        canSeeInventory
                          ? "block truncate font-medium hover:text-primary hover:underline"
                          : "block truncate font-medium"
                      }
                      href={
                        canSeeInventory
                          ? `/admin/inventory?q=${encodeURIComponent(product.code)}`
                          : undefined
                      }
                    >
                      {product.name}
                    </a>
                    <span className="text-xs text-muted-foreground">{product.code}</span>
                  </span>
                  <span className="shrink-0 rounded-full bg-primary/10 px-2 py-1 text-xs font-medium text-primary">
                    {number.format(product.quantity)} left
                  </span>
                </li>
              ))}
            </ul>
            {(stock.data?.total ?? 0) > 4 && (
              <p className="mt-2 text-xs text-muted-foreground">
                Showing 4 of {number.format(stock.data!.total)} products.
              </p>
            )}
          </DataState>
        </Panel>
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Breakdown
          title="Tailoring orders by garment"
          query={tailoring}
          data={
            tailoring.data?.garments.map((row) => ({ name: row.garment, value: row.received })) ??
            []
          }
        />
        <Breakdown
          title="Sales by category"
          query={sales}
          data={sales.data?.groups.map((row) => ({ name: row.name, value: row.net_sales })) ?? []}
          currency
        />
        <Breakdown title="Expenses by category" query={expenses} data={expenseGroups} currency />
        <Breakdown
          title="Collections by payment method"
          query={sales}
          data={
            sales.data?.methods.map((row) => ({
              name: paymentModeLabel(row.method),
              value: row.amount,
            })) ?? []
          }
          currency
        />
      </div>
      <nav aria-label="Overview reports" className="flex flex-wrap items-center gap-x-5 gap-y-2">
        {canSell && (
          <>
            <PanelLink href="/admin/sales?view=close">Today’s close</PanelLink>
            <PanelLink href="/admin/sales?view=due">Unpaid bills</PanelLink>
          </>
        )}
        {canSeeTailoring && (
          <PanelLink href="/admin/stitching?board=overdue">Overdue tailoring orders</PanelLink>
        )}
        {canSeeReports && (
          <Button asChild variant="ghost" size="sm">
            <Link to="/admin/reports/advanced-analytics">
              Advanced Analytics <ArrowUpRight aria-hidden />
            </Link>
          </Button>
        )}
        <ExportExcelButton
          filename="dashboard"
          load={async () => {
            const { stats } = await apiFetch<{ stats: DashboardStats }>("/api/dashboard");
            return [
              {
                name: "Today",
                columns: ["Figure", "Value"],
                rows: [
                  ["Bills today", stats.billsToday],
                  ["Billed", stats.salesAmount],
                  ["Sales quantity", stats.salesQuantity],
                  ["Collected", stats.collections],
                  ["Still due on today's bills", stats.dueOnToday],
                  ["Cash", stats.cash],
                  ["UPI", stats.upi],
                  ["Card", stats.card],
                  ["Ready for pickup", stats.readyStitching],
                  ["Stitching due today", stats.dueTodayStitching],
                  ["Stitching past the date", stats.overdueStitching],
                ],
              },
            ];
          }}
        />
      </nav>
    </div>
  );
}
