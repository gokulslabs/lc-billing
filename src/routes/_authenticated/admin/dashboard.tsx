import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { apiFetch } from "@/lib/api";
import type { DashboardStats } from "@/lib/dashboard";
import { formatRupees } from "@/lib/products";
import { shopDateLabel, shopGreeting } from "@/lib/sales";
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

  return (
    <div className="mx-auto max-w-[100rem] space-y-10 p-6 md:p-10">
      <section className="rounded-3xl bg-[image:var(--gradient-primary)] p-8 text-primary-foreground shadow-[var(--shadow-soft)] md:p-10">
        <p className="text-xs uppercase tracking-[0.3em] opacity-90">{today}</p>
        <h1 className="mt-3 text-4xl font-semibold md:text-5xl">
          {shopGreeting()}, {name}
        </h1>
        <p className="mt-2 max-w-lg text-sm opacity-95">
          What needs a person today, then the money that came in.
        </p>
      </section>

      <nav aria-label="Counter shortcuts" className="flex flex-wrap gap-2">
        <Button asChild>
          <a href="/admin/sales?view=new">New bill</a>
        </Button>
        <Button asChild variant="outline">
          <a href="/admin/stitching?order=new">New stitching order</a>
        </Button>
        <Button asChild variant="outline">
          <a href="/admin/inventory">Stock lookup</a>
        </Button>
      </nav>

      <section>
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-2xl font-semibold">Needs a person</h2>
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
        <div className="grid gap-4 md:grid-cols-2">
          {NEEDS.map((item) => {
            const value = stats.data?.stats[item.key];
            const shown = value == null ? "…" : String(value);
            return (
              <a
                key={item.key}
                href={item.href}
                className="rounded-2xl border border-border bg-card p-5 transition-colors hover:border-primary"
              >
                <p className="text-sm text-muted-foreground">{item.label}</p>
                <p className="mt-2 text-3xl font-semibold tabular-nums">{shown}</p>
                <p className="mt-2 text-sm text-muted-foreground">{item.detail}</p>
              </a>
            );
          })}
        </div>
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
