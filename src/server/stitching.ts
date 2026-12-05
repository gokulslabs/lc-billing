import { Hono } from "hono";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { blankToNull } from "@/lib/customers";
import {
  cleanMeasurements,
  STITCHING_STATUSES,
  TAILORING_CATEGORIES,
  type TailoringCategory,
  stitchingOrderSchema,
  stitchingStatusSchema,
  zodMessage,
  type StitchingMeasurement,
  type StitchingOrder,
  type StitchingProduct,
  type StitchingStatus,
} from "@/lib/stitching";
import { pageRange, readPage } from "@/lib/paging";
import type { TailoringBilling, TailoringListDetails } from "@/lib/tailoring-workflow";
import { rangeProblem } from "@/lib/reports";
import { shopToday } from "@/lib/sales";
import { denyUnlessAdmin, requireShop } from "@/server/guard";
import { readAll, readIn } from "@/server/read-all";

type Env = { Variables: { userId: string } };

type OrderRow = {
  id: string;
  order_no: string;
  customer_id: string;
  stitching_product_id: string | null;
  bag_no: string | null;
  ordered_on: string;
  delivery_on: string | null;
  status: string;
  amount: number | string;
  description: string | null;
  processes: string[];
  customer_record?: boolean;
  wearer?: string | null;
  garment_category?: string | null;
  design_details?: string | null;
  garment_size?: string | null;
  tailoring_notes?: string | null;
  other_measurements?: string | null;
};

const orderFields =
  "id,order_no,customer_id,stitching_product_id,bag_no,ordered_on,delivery_on,status,amount,description,processes";
const detailFields =
  "customer_record,wearer,garment_category,design_details,garment_size,tailoring_notes,other_measurements";

export async function tailoringRecordsAvailable() {
  const { error } = await supabaseAdmin.from("stitching_orders").select("customer_record").limit(0);
  if (!error) return true;
  if (error.code === "42703") return false;
  throw new Error("Could not check tailoring records.");
}

const stitching = new Hono<Env>();
stitching.use("*", requireShop);

stitching.get("/board", async (c) => {
  if (!(await tailoringRecordsAvailable())) {
    const empty = { orders: [], total: 0 };
    return c.json({ today: empty, week: empty, ready: empty, overdue: empty });
  }
  const { data, error } = await supabaseAdmin.rpc("shop_stitching_board", {
    p_today: shopToday(),
  });
  if (error || !data) return c.json({ error: "Could not load the stitching board." }, 500);
  const board = data as unknown as Record<
    "overdue" | "today" | "week" | "ready",
    { orders: StitchingOrder[]; total: number }
  >;
  return c.json(board);
});

stitching.get("/products", async (c) => {
  const products = await loadProducts();
  if (!products) return c.json({ error: "Could not load garments." }, 500);
  return c.json({ products });
});

stitching.get("/tailors", async (c) => {
  const list = () =>
    supabaseAdmin
      .from("employees")
      .select("id, full_name")
      .eq("department", "TAILORING")
      .order("full_name");
  const active = await list().is("archived_at", null);
  const { data, error } = active.error?.code === "42703" ? await list() : active;
  if (error) return c.json({ error: "Could not load tailors." }, 500);
  return c.json({ tailors: data.map(({ id, full_name }) => ({ id, name: full_name })) });
});

stitching.get("/billable", async (c) => {
  const customer = z.uuid().safeParse(c.req.query("customerId"));
  if (!customer.success) return c.json({ error: "Choose a customer." }, 400);
  const { data, error } = await supabaseAdmin.rpc("shop_billable_stitching", {
    p_customer_id: customer.data,
    p_query: c.req.query("q")?.trim().slice(0, 60) ?? "",
  });
  if (error?.code === "PGRST202") return c.json({ available: false, orders: [] });
  if (error) return c.json({ error: "Could not load unbilled orders." }, 500);
  return c.json({ available: true, orders: data ?? [] });
});

stitching.get("/:id/billing", async (c) => {
  const { data, error } = await supabaseAdmin.rpc("shop_stitching_billing", {
    p_order_id: c.req.param("id"),
  });
  if (error?.code === "PGRST202") return c.json({ billing: null });
  if (error) return c.json({ error: "Could not load order billing." }, 500);
  return c.json({ billing: data as unknown as TailoringBilling | null });
});

stitching.get("/", async (c) => {
  const exporting = c.req.query("export") === "1";
  const view = c.req.query("view");
  const scoped = view === "orders" || view === "records";
  if (exporting) {
    const denied = await denyUnlessAdmin(c);
    if (denied) return denied;
  }
  const q = (c.req.query("q") ?? "").trim().slice(0, 80);
  const status = (c.req.query("status") ?? "").trim();
  const due = c.req.query("due") ?? "";
  const sort = c.req.query("sort");
  const month = c.req.query("month") ?? "";
  if (month && !/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) {
    return c.json({ error: "Choose a valid month." }, 400);
  }
  const exactDate = c.req.query("date") ?? "";
  if (exactDate && !/^20\d{2}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(exactDate)) {
    return c.json({ error: "Choose a valid date." }, 400);
  }
  const rangeStart = c.req.query("from") ?? "";
  const rangeEnd = c.req.query("to") ?? "";
  const range = Boolean(rangeStart || rangeEnd);
  if (range && rangeProblem(rangeStart, rangeEnd))
    return c.json({ error: "Choose a valid report period." }, 400);
  const dateColumn = c.req.query("dateBy") === "due" ? "delivery_on" : "ordered_on";
  const sortRelation =
    sort === "customer" ? "customers" : sort === "product" ? "stitching_products" : null;
  const sortColumn =
    sort === "order_no" || sort === "bag_no" || sort === "ordered_on" || sort === "status"
      ? sort
      : null;
  const soon = due === "soon";
  const safe = q.replace(/[%_,.()]/g, "").toLowerCase();
  const page = readPage(c.req.query("page"));
  if (q && !safe) return c.json({ orders: [], total: 0, page });
  const hasRecords = scoped && (await tailoringRecordsAvailable());
  if (view === "orders" && !hasRecords) return c.json({ orders: [], total: 0, page });
  const namedGarments = safe
    ? await supabaseAdmin.from("stitching_products").select("id").ilike("name", `%${safe}%`)
    : { data: [], error: null };
  if (namedGarments.error) return c.json({ error: "Could not search garments." }, 500);
  const namedCustomers = safe
    ? await supabaseAdmin
        .from("customers")
        .select("id")
        .or(`name.ilike.%${safe}%,phone.ilike.%${safe}%,book_no.ilike.%${safe}%`)
        .limit(100)
    : { data: [], error: null };
  if (namedCustomers.error) return c.json({ error: "Could not search customers." }, 500);
  const customerIds = ((namedCustomers.data ?? []) as { id: string }[]).map((row) => row.id);
  const today = shopToday();
  const fields = hasRecords ? `${orderFields},${detailFields}` : orderFields;
  const ordersQuery = () => {
    const ranked = supabaseAdmin
      .from("stitching_orders")
      .select(sortRelation ? `${fields},${sortRelation}(name)` : fields, { count: "exact" });
    if (hasRecords) ranked.eq("customer_record", view === "records");
    const matched =
      due === "today"
        ? ranked.in("status", ["PENDING", "TRIAL"]).eq("delivery_on", today)
        : due === "overdue"
          ? ranked.in("status", ["PENDING", "TRIAL"]).lt("delivery_on", today)
          : due === "week"
            ? ranked
                .in("status", ["PENDING", "TRIAL"])
                .gt("delivery_on", today)
                .lte("delivery_on", plusDays(today, 7))
            : soon
              ? ranked.in("status", ["PENDING", "TRIAL"]).lte("delivery_on", plusDays(today, 7))
              : status
                ? ranked.eq("status", status)
                : ranked;
    const filtered = range
      ? matched.gte(dateColumn, rangeStart).lte(dateColumn, rangeEnd)
      : exactDate
        ? matched.eq(dateColumn, exactDate)
        : month
          ? matched
              .gte(dateColumn, month + "-01")
              .lt(dateColumn, plusDays(month + "-28", 4).slice(0, 7) + "-01")
          : matched;
    const garmentIds = namedGarments.data?.map(({ id }) => id) ?? [];
    const searched = safe
      ? filtered.or(
          [
            `order_no.ilike.%${safe}%`,
            `bag_no.ilike.%${safe}%`,
            ...(customerIds.length ? [`customer_id.in.(${customerIds.join(",")})`] : []),
            ...(garmentIds.length ? [`stitching_product_id.in.(${garmentIds.join(",")})`] : []),
            ...(hasRecords ? [`wearer.ilike.%${safe}%`, `design_details.ilike.%${safe}%`] : []),
          ].join(","),
        )
      : filtered;
    const orderBy = sortRelation ? `${sortRelation}(name)` : sortColumn;
    if (orderBy && orderBy !== "ordered_on") {
      return searched
        .order(orderBy, { ascending: c.req.query("dir") !== "desc", nullsFirst: false })
        .order("id");
    }
    if (!orderBy && (due === "today" || due === "week" || due === "overdue" || soon)) {
      return searched.order("delivery_on", { ascending: true }).order("id", { ascending: true });
    }
    const ascending = orderBy === "ordered_on" && c.req.query("dir") !== "desc";
    return searched.order("ordered_on", { ascending }).order("order_no", { ascending });
  };
  if (exporting) {
    const loaded = await readAll<OrderRow>((from, to) =>
      ordersQuery().range(from, to).overrideTypes<OrderRow[], { merge: false }>(),
    );
    if (!loaded || loaded.truncated)
      return c.json({ error: "Could not load all orders. Choose a shorter period." }, 500);
    const named = await withNames(loaded.rows);
    if (!named) return c.json({ error: "Could not load orders." }, 500);
    const measurements = new Map<string, StitchingMeasurement[]>();
    return c.json({
      orders: loaded.rows.map((row) => toOrder(row, named.customers, named.products, measurements)),
      total: loaded.rows.length,
      page: 1,
    });
  }
  const { from, to } = pageRange(page);
  const { data, error, count } = await ordersQuery()
    .range(from, to)
    .overrideTypes<OrderRow[], { merge: false }>();
  if (error) return c.json({ error: "Could not load orders." }, 500);
  const rows = (data ?? []) as OrderRow[];
  const named = await withNames(rows);
  if (!named) return c.json({ error: "Could not load orders." }, 500);
  const measurements = new Map<string, StitchingMeasurement[]>();
  const details =
    view !== "records" && c.req.query("details") === "1"
      ? await tailoringListDetails(rows.map(({ id }) => id))
      : null;
  return c.json({
    orders: rows.map((row) => toOrder(row, named.customers, named.products, measurements)),
    details,
    total: count ?? rows.length,
    page,
  });
});

async function tailoringListDetails(
  ids: string[],
): Promise<Record<string, TailoringListDetails> | null> {
  if (!ids.length) return {};
  const [orders, lines] = await Promise.all([
    supabaseAdmin.from("stitching_orders").select("id,tailor_id,checkout_billable").in("id", ids),
    readIn<{ invoice_id: string; stitching_order_id: string | null }>(ids, (chunk, from, to) =>
      supabaseAdmin
        .from("invoice_lines")
        .select("invoice_id,stitching_order_id")
        .in("stitching_order_id", chunk)
        .order("id")
        .range(from, to),
    ),
  ]);
  if (orders.error || !lines) return null;
  const tailorIds = [
    ...new Set(orders.data.flatMap(({ tailor_id }) => (tailor_id ? [tailor_id] : []))),
  ];
  const [staff, bills] = await Promise.all([
    tailorIds.length
      ? supabaseAdmin.from("employees").select("id,full_name").in("id", tailorIds)
      : { data: [], error: null },
    readIn<{ id: string; bill_no: string }>(
      lines.map(({ invoice_id }) => invoice_id),
      (chunk, from, to) =>
        supabaseAdmin
          .from("invoices")
          .select("id,bill_no")
          .in("id", chunk)
          .neq("status", "cancelled")
          .order("id")
          .range(from, to),
    ),
  ]);
  if (staff.error || !bills) return null;
  const names = new Map(staff.data.map(({ id, full_name }) => [id, full_name]));
  const byBill = new Map(bills.map(({ id, bill_no }) => [id, { id, billNo: bill_no }]));
  const byOrder = new Map(
    lines.flatMap((line) => {
      const bill = byBill.get(line.invoice_id);
      return bill && line.stitching_order_id ? [[line.stitching_order_id, bill] as const] : [];
    }),
  );
  return Object.fromEntries(
    orders.data.map((order) => [
      order.id,
      {
        tailorName: names.get(order.tailor_id ?? "") ?? null,
        billingEnabled: order.checkout_billable,
        bill: byOrder.get(order.id) ?? null,
      },
    ]),
  );
}

stitching.post("/", async (c) => {
  const parsed = await readOrder(c);
  if ("error" in parsed) return c.json({ error: parsed.error }, parsed.status);
  if (!parsed.deliveryOn) return c.json({ error: "Choose a due date." }, 400);
  const request = stitchingSaveArgs(null, parsed);
  let saved = await saveOrder(request);
  if (saved.error?.code === "23505") {
    saved = await saveOrder(request);
  }
  if (saved.error?.code === "PT409") return c.json({ error: saved.error.message }, 409);
  if (saved.error?.code === "PGRST202")
    return c.json({ error: "New tailoring orders require the tailoring database update." }, 503);
  if (saved.error || !saved.data) return c.json({ error: "Could not save the order." }, 500);
  const order = await loadOrder(saved.data);
  if (!order) return c.json({ error: "Order was saved but could not be loaded." }, 500);
  return c.json({ order }, 201);
});

stitching.get("/:id", async (c) => {
  const order = await loadOrder(c.req.param("id"));
  if (!order) return c.json({ error: "Order not found." }, 404);
  return c.json({ order });
});

stitching.patch("/:id/status", async (c) => {
  if (!(await tailoringRecordsAvailable()))
    return c.json({ error: "This preview has customer tailoring records only." }, 409);
  const parsed = stitchingStatusSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  const { data, error } = await supabaseAdmin
    .from("stitching_orders")
    .update({ status: parsed.data.status })
    .eq("id", c.req.param("id"))
    .select("id")
    .maybeSingle();
  if (error?.code === "PT409") return c.json({ error: error.message }, 409);
  if (error) return c.json({ error: "Could not move the order." }, 500);
  if (!data) return c.json({ error: "Order not found." }, 404);
  const order = await loadOrder(data.id);
  if (!order) return c.json({ error: "Could not load the order." }, 500);
  return c.json({ order });
});

stitching.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const parsed = await readOrder(c);
  if ("error" in parsed) return c.json({ error: parsed.error }, parsed.status);
  const { data, error } = await saveOrder(stitchingSaveArgs(id, parsed));
  if (error?.code === "PT409") return c.json({ error: error.message }, 409);
  if (error?.code === "PGRST202")
    return c.json(
      { error: "Editing tailoring orders requires the tailoring database update." },
      503,
    );
  if (error) return c.json({ error: "Could not update the order." }, 500);
  if (!data) return c.json({ error: "Order not found." }, 404);
  const order = await loadOrder(id);
  if (!order) return c.json({ error: "Could not load the order." }, 500);
  return c.json({ order });
});

stitching.delete("/:id", async (c) => {
  if (!(await tailoringRecordsAvailable()))
    return c.json({ error: "This preview has customer tailoring records only." }, 409);
  const { error } = await supabaseAdmin
    .from("stitching_orders")
    .delete()
    .eq("id", c.req.param("id"));
  if (error?.code === "23503")
    return c.json({ error: "This order has invoice history and cannot be deleted." }, 409);
  if (error) return c.json({ error: "Could not remove the order." }, 500);
  return c.json({ ok: true });
});

async function readOrder(c: { req: { json: () => Promise<unknown> } }): Promise<
  | {
      input: ReturnType<typeof stitchingOrderSchema.parse>;
      measurements: StitchingMeasurement[];
      deliveryOn: string | null;
    }
  | { error: string; status: 400 }
> {
  const parsed = stitchingOrderSchema.safeParse(await readJson(c));
  if (!parsed.success) return { error: zodMessage(parsed.error), status: 400 };
  if (parsed.data.deliveryOn && !/^\d{4}-\d{2}-\d{2}$/.test(parsed.data.deliveryOn)) {
    return { error: "Enter a valid delivery date.", status: 400 };
  }
  const measurements = cleanMeasurements(parsed.data.measurements);
  if (typeof measurements === "string") return { error: measurements, status: 400 };
  const customer = await supabaseAdmin
    .from("customers")
    .select("id")
    .eq("id", parsed.data.customerId)
    .maybeSingle();
  if (customer.error || !customer.data) return { error: "Choose a customer.", status: 400 };
  const product = await supabaseAdmin
    .from("stitching_products")
    .select("id")
    .eq("id", parsed.data.productId)
    .maybeSingle();
  if (product.error || !product.data) return { error: "Choose a garment.", status: 400 };
  return { input: parsed.data, measurements, deliveryOn: parsed.data.deliveryOn || null };
}

async function loadOrder(id: string): Promise<StitchingOrder | null> {
  const available = await tailoringRecordsAvailable();
  const { data, error } = await supabaseAdmin
    .from("stitching_orders")
    .select(available ? `${orderFields},${detailFields}` : orderFields)
    .eq("id", id)
    .maybeSingle()
    .overrideTypes<OrderRow, { merge: false }>();
  if (error || !data) return null;
  const row = available ? data : { ...data, customer_record: true };
  const named = await withNames([row]);
  if (!named) return null;
  const measurements = await loadMeasurements([row.id]);
  if (!measurements) return null;
  return toOrder(row, named.customers, named.products, measurements);
}

async function loadProducts(): Promise<StitchingProduct[] | null> {
  const { data, error } = await supabaseAdmin
    .from("stitching_products")
    .select("id, name, sort_order")
    .order("sort_order")
    .order("name");
  if (error) return null;
  const ids = (data ?? []).map((row) => row.id);
  const fields = ids.length
    ? await supabaseAdmin
        .from("stitching_measurement_fields")
        .select("id, stitching_product_id, label, sort_order")
        .in("stitching_product_id", ids)
        .order("sort_order")
    : { data: [], error: null };
  if (fields.error) return null;
  const grouped = new Map<string, StitchingProduct["measurements"]>();
  for (const field of fields.data ?? []) {
    const list = grouped.get(field.stitching_product_id) ?? [];
    list.push({ id: field.id, label: field.label, sortOrder: field.sort_order });
    grouped.set(field.stitching_product_id, list);
  }
  return (data ?? []).map((row) => ({
    id: row.id,
    name: row.name,
    measurements: grouped.get(row.id) ?? [],
  }));
}

function plusDays(iso: string, days: number): string {
  const [year, month, date] = iso.split("-").map(Number);
  const next = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, date ?? 1));
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

async function withNames(rows: OrderRow[]): Promise<{
  customers: Map<string, { name: string; phone: string }>;
  products: Map<string, string>;
} | null> {
  const customerIds = [...new Set(rows.map((row) => row.customer_id))];
  const productIds = [
    ...new Set(rows.flatMap((row) => (row.stitching_product_id ? [row.stitching_product_id] : []))),
  ];
  const customers = await readIn<{ id: string; name: string; phone: string | null }>(
    customerIds,
    (chunk, from, to) =>
      supabaseAdmin
        .from("customers")
        .select("id, name, phone")
        .in("id", chunk)
        .order("id")
        .range(from, to),
  );
  const products = await readIn<{ id: string; name: string }>(productIds, (chunk, from, to) =>
    supabaseAdmin
      .from("stitching_products")
      .select("id, name")
      .in("id", chunk)
      .order("id")
      .range(from, to),
  );
  if (!customers || !products) return null;
  return {
    customers: new Map(
      customers.map((row) => [row.id, { name: row.name, phone: row.phone ?? "" }]),
    ),
    products: new Map(products.map((row) => [row.id, row.name])),
  };
}

async function loadMeasurements(
  ids: string[],
): Promise<Map<string, StitchingMeasurement[]> | null> {
  if (ids.length === 0) return new Map();
  const data = await readIn<{ order_id: string; label: string; value: string; sort_order: number }>(
    ids,
    (chunk, from, to) =>
      supabaseAdmin
        .from("stitching_order_measurements")
        .select("order_id, label, value, sort_order")
        .in("order_id", chunk)
        .order("sort_order")
        .order("id")
        .range(from, to),
  );
  if (!data) return null;
  const grouped = new Map<string, StitchingMeasurement[]>();
  for (const row of data) {
    const list = grouped.get(row.order_id) ?? [];
    list.push({ label: row.label, value: row.value });
    grouped.set(row.order_id, list);
  }
  return grouped;
}

function saveOrder(request: ReturnType<typeof stitchingSaveArgs>) {
  return supabaseAdmin.rpc("shop_save_tailoring_order", request);
}

function stitchingSaveArgs(
  id: string | null,
  parsed: Exclude<Awaited<ReturnType<typeof readOrder>>, { error: string }>,
) {
  const { input, measurements, deliveryOn } = parsed;
  return {
    p_id: id,
    p_order: {
      customer_id: input.customerId,
      stitching_product_id: input.productId,
      bag_no: blankToNull(input.bagNo),
      ordered_on: input.orderedOn,
      delivery_on: deliveryOn,
      status: input.status,
      amount: input.amount,
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.processes !== undefined ? { processes: input.processes } : {}),
      ...(input.tailorId !== undefined ? { tailor_id: input.tailorId } : {}),
      ...(input.wearer !== undefined ? { wearer: input.wearer || null } : {}),
      ...(input.category !== undefined ? { garment_category: input.category } : {}),
      ...(input.design !== undefined ? { design_details: input.design || null } : {}),
      ...(input.size !== undefined ? { garment_size: input.size || null } : {}),
      ...(input.notes !== undefined ? { tailoring_notes: input.notes || null } : {}),
      ...(input.otherMeasurements !== undefined
        ? { other_measurements: input.otherMeasurements || null }
        : {}),
    },
    p_measurements: measurements.map(({ label, value }) => ({ label, value })),
  };
}

function toOrder(
  row: OrderRow,
  customers: Map<string, { name: string; phone: string }>,
  products: Map<string, string>,
  measurements: Map<string, StitchingMeasurement[]>,
): StitchingOrder {
  return {
    id: row.id,
    orderNo: row.order_no,
    customerId: row.customer_id,
    customerName: customers.get(row.customer_id)?.name ?? "",
    customerPhone: customers.get(row.customer_id)?.phone ?? "",
    productId: row.stitching_product_id ?? "",
    productName: row.stitching_product_id ? (products.get(row.stitching_product_id) ?? "") : "",
    bagNo: row.bag_no,
    orderedOn: row.ordered_on,
    deliveryOn: row.delivery_on,
    status: isStatus(row.status) ? row.status : "PENDING",
    amount: Number(row.amount),
    description: row.description,
    processes: row.processes,
    customerRecord: row.customer_record ?? false,
    wearer: row.wearer ?? null,
    category: TAILORING_CATEGORIES.find((category) => category === row.garment_category) ?? null,
    design: row.design_details ?? null,
    size: row.garment_size ?? null,
    notes: row.tailoring_notes ?? null,
    otherMeasurements: row.other_measurements ?? null,
    measurements: measurements.get(row.id) ?? [],
  };
}

function isStatus(value: string): value is StitchingStatus {
  return (STITCHING_STATUSES as readonly string[]).includes(value);
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

export { stitching as stitchingRoutes };
