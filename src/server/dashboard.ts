import { Hono } from "hono";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { NEW_COUNTER_FROM, shopToday } from "@/lib/sales";
import { getCatalogue } from "@/server/catalogue-cache";
import { readAll } from "@/server/read-all";
import { requireShop } from "@/server/guard";
import { correctDailyDue, historicalBalances } from "@/server/historical-bills";

type Env = { Variables: { userId: string } };

const dashboard = new Hono<Env>();
dashboard.use("*", requireShop);

dashboard.get("/", async (c) => {
  const date = shopToday();
  const { data: stats, error } = await supabaseAdmin.rpc("shop_dashboard_summary", {
    p_day: date,
    p_new_counter_from: NEW_COUNTER_FROM,
  });
  if (error || !stats) return c.json({ error: "Could not load the dashboard." }, 500);
  return c.json({ stats: correctDailyDue(stats as Record<string, unknown>, date, await historicalBalances()) });
});

dashboard.get("/low-stock", async (c) => {
  const { data, error } = await supabaseAdmin.rpc("shop_dashboard_low_stock");
  if (!error && data)
    return c.json(
      data as { products: { code: string; name: string; quantity: number }[]; total: number },
    );

  // Keep the endpoint working on a deployment before the matching migration is applied.
  const [catalogue, stock] = await Promise.all([
    getCatalogue(),
    readAll<{ product_id: string; quantity: number }>((from, to) =>
      supabaseAdmin
        .from("inventory_items")
        .select("product_id, quantity")
        .eq("status", "available")
        .gt("quantity", 0)
        .order("id")
        .range(from, to),
    ),
  ]);
  if (!catalogue || !stock) return c.json({ error: "Could not load low stock." }, 500);

  const quantities = new Map<string, number>();
  for (const row of stock.rows) {
    quantities.set(row.product_id, (quantities.get(row.product_id) ?? 0) + Number(row.quantity));
  }
  const lowStock = catalogue.products.flatMap(({ id, code, name, unit }) => {
    const quantity = quantities.get(id) ?? 0;
    return unit === "NO" && quantity > 0 && quantity <= 5 ? [{ code, name, quantity }] : [];
  });
  lowStock.sort((a, b) => a.quantity - b.quantity || a.code.localeCompare(b.code));
  return c.json({ products: lowStock.slice(0, 4), total: lowStock.length });
});

export { dashboard as dashboardRoutes };
