import { lazy, Suspense } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { apiFetch } from "@/lib/api";
import type { DashboardStats } from "@/lib/dashboard";
import { formatRupees } from "@/lib/products";
import { shopDateLabel, shopGreeting, shopToday } from "@/lib/sales";
import { monthStart } from "@/lib/reports";
import type { ReportAnalytics } from "@/lib/report-analytics";
import { ArrowUpRight, Boxes, Receipt, Scissors } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";

export const Route = createFileRoute("/_authenticated/admin/dashboard")({
  head: () => ({
    meta: [
      { title: "Dashboard — Ladies Collections" },
      { name: "description", content: "Today's sales, stock and customers at a glance." },
      { property: "og:title", content: "Dashboard — Ladies Collections" },
      { property: "og:description", content: "Today's sales, stock and customers at a glance." },
    ],
  }),
  component: Dashboard,
});

const OverviewCharts = lazy(() =>
  import("@/components/reports/AnalyticsVisualizations").then(({ AnalyticsVisualizations }) => ({
    default: AnalyticsVisualizations,
  })),
);

const NEEDS: { key: keyof DashboardStats; label: string; detail: string; href: string }[] = [
  {
    key: "billsToday",
    label: "Bills today",
    detail: "Open Sales to write the next one",
    href: "/admin/sales",
  },
  {
    key: "unpaidBills",
    label: "Unpaid bills",
    detail: "Open the bills list to follow up",
    href: "/admin/sales?view=due",
  },
  {
    key: "readyStitching",
    label: "Ready for pickup",
    detail: "Call these customers",
    href: "/admin/stitching?board=ready",
  },
  {
    key: "dueTodayStitching",
    label: "Stitching due today",
    detail: "Orders awaiting completion",
    href: "/admin/stitching?board=today",
  },
  {
    key: "overdueStitching",
    label: "Stitching past the date",
    detail: "Orders awaiting completion",
    href: "/admin/stitching?board=overdue",
  },
];

function CloseFigure({
  label,
  value,
  quantity = false,
}: {
  label: string;
  value: number | undefined;
  quantity?: boolean;
}) {
  return (
    <div>
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className="mt-1 text-2xl font-semibold tabular-nums">
        {value == null ? "…" : quantity ? value.toLocaleString("en-IN") : formatRupees(value)}
      </p>
    </div>
  );
}

function Dashboard() {
  const { user } = useAuth();
  const { data: profile } = useQuery({
    queryKey: ["profile", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const { data } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", user!.id)
        .maybeSingle();
      return data;
    },
  });
  const stats = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => apiFetch<{ stats: DashboardStats }>("/api/dashboard"),
  });
  const name = profile?.full_name?.split(" ")[0] ?? "there";
  const today = shopDateLabel();
  const date = shopToday();
  const month = monthStart(date);
  const analytics = useQuery({
    queryKey: ["report-analytics", month, date],
    queryFn: () => apiFetch<ReportAnalytics>(`/api/reports/analytics?from=${month}&to=${date}`),
  });

  return (
    <div className="mx-auto max-w-[100rem] space-y-6 p-4 md:p-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="mb-1 text-sm text-muted-foreground">{today}</p>
          <h1 className="font-semibold">Overview</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            {shopGreeting()}, {name}. Here’s what’s happening at the shop today.
          </p>
        </div>
        <nav aria-label="Counter shortcuts" className="flex flex-wrap gap-2">
          <Button asChild>
            <a href="/admin/sales?view=new">
              <Receipt aria-hidden />
              New invoice
            </a>
          </Button>
          <Button asChild variant="outline">
            <a href="/admin/stitching?order=new">
              <Scissors aria-hidden />
              New tailoring order
            </a>
          </Button>
          <Button asChild variant="outline">
            <Link to="/admin/inventory">
              <Boxes aria-hidden />
              Stock lookup
            </Link>
          </Button>
        </nav>
      </header>

      <section className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4" aria-label="Today's figures">
        {(
          [
            ["Net sales today", "salesAmount", false],
            ["Collected today", "collections", false],
            ["Bills today", "billsToday", true],
            ["Due on today's bills", "dueOnToday", false],
          ] as const
        ).map(([label, key, quantity]) => (
          <div key={key} className="rounded-xl border bg-card p-4">
            <CloseFigure label={label} value={stats.data?.stats[key]} quantity={quantity} />
          </div>
        ))}
      </section>

      <section>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-2xl font-semibold">Needs attention</h2>
          <ExportExcelButton
            filename="dashboard"
            load={async () => {
              const figures = stats.data?.stats;
              if (!figures) throw new Error("The dashboard is still loading.");
              return [
                {
                  name: "Today",
                  columns: ["Figure", "Value"],
                  rows: [
                    ["Bills today", figures.billsToday],
                    ["Billed", figures.salesAmount],
                    ["Sales quantity", figures.salesQuantity],
                    ["Collected", figures.collections],
                    ["Still due on today's bills", figures.dueOnToday],
                    ["Cash", figures.cash],
                    ["UPI", figures.upi],
                    ["Card", figures.card],
                    ["Ready for pickup", figures.readyStitching],
                    ["Stitching due today", figures.dueTodayStitching],
                    ["Stitching past the date", figures.overdueStitching],
                  ],
                },
              ];
            }}
          />
        </div>
        {stats.error instanceof Error ? (
          <p className="mb-4 text-sm text-destructive">{stats.error.message}</p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {NEEDS.map((item) => {
            const value = stats.data?.stats[item.key];
            const shown = value == null ? "…" : String(value);
            return (
              <a
                key={item.key}
                href={item.href}
                className="rounded-xl border border-border bg-card p-4 transition-colors hover:border-primary"
              >
                <p className="text-sm text-muted-foreground">{item.label}</p>
                <p className="mt-2 text-3xl font-semibold tabular-nums">{shown}</p>
                <p className="mt-2 text-sm text-muted-foreground">{item.detail}</p>
              </a>
            );
          })}
        </div>
      </section>

      <section className="rounded-xl border bg-card p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Month to date</h2>
          <Button asChild variant="ghost" size="sm">
            <Link to="/admin/reports/advanced-analytics">
              Advanced Analytics <ArrowUpRight aria-hidden />
            </Link>
          </Button>
        </div>
        {analytics.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading analytics…
          </p>
        ) : null}
        {analytics.error ? (
          <p role="alert" className="text-sm text-destructive">
            {analytics.error.message}
          </p>
        ) : null}
        {analytics.data ? (
          <Suspense fallback={<p role="status">Loading charts…</p>}>
            <OverviewCharts data={analytics.data} view="overview" />
          </Suspense>
        ) : null}
      </section>
      <section>
        <h2 className="mb-4 text-2xl font-semibold">Today's close</h2>
        <a
          href="/admin/sales?view=close"
          className="grid gap-4 rounded-2xl border border-border bg-card p-5 transition-colors hover:border-primary md:grid-cols-3"
        >
          <CloseFigure label="Billed" value={stats.data?.stats.salesAmount} />
          <CloseFigure label="Collected" value={stats.data?.stats.collections} />
          <CloseFigure label="Still due on today's bills" value={stats.data?.stats.dueOnToday} />
          <CloseFigure label="Cash" value={stats.data?.stats.cash} />
          <CloseFigure label="UPI" value={stats.data?.stats.upi} />
          <CloseFigure label="Card" value={stats.data?.stats.card} />
          <CloseFigure label="Sales quantity" value={stats.data?.stats.salesQuantity} quantity />
        </a>
      </section>
    </div>
  );
}
