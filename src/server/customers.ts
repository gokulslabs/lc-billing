import { Hono } from "hono";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { isPendingPayment, paymentStatus } from "@/lib/sales";
import {
  blankToNull,
  customerSchema,
  UNRECORDED_NAME,
  zodMessage,
  type Customer,
  type CustomerActivity,
  type CustomerBill,
  type CustomerOrder,
} from "@/lib/customers";
import { familyMeasurementSchema, TAILORING_SERVICE_PRODUCT } from "@/lib/tailoring-workflow";
import { cleanMeasurements } from "@/lib/stitching";
import { pageRange, readPage } from "@/lib/paging";
import { denyUnlessAdmin, requireShop } from "@/server/guard";
import { readAll, readIn } from "@/server/read-all";

import { tailoringRecordsAvailable } from "@/server/stitching";

type Env = { Variables: { userId: string } };

type CustomerRow = {
  id: string;
  name: string;
  address: string | null;
  phone: string | null;
  book_no: string | null;
};

const customers = new Hono<Env>();
customers.use("*", requireShop);

customers.get("/lookup", async (c) => {
  const phone = (c.req.query("phone") ?? "").trim().slice(0, 20);
  if (!phone) return c.json({ customer: null });
  const { data, error } = await supabaseAdmin
    .from("customers")
    .select("id, name, address, phone, book_no")
    .eq("phone", phone)
    .order("name")
    .limit(1);
  if (error) return c.json({ error: "Could not look up that phone." }, 500);
  const row = ((data ?? []) as CustomerRow[])[0];
  return c.json({ customer: row ? toCustomer(row) : null });
});

customers.get("/", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 80);
  const escaped = q.replace(/[\\%_]/g, "\\$&");
  const pattern = `"%${escaped.replace(/[\\"]/g, "\\$&")}%"`;
  const page = readPage(c.req.query("page"));
  const sort = c.req.query("sort");
  const activitySort =
    sort === "bill_count" ||
    sort === "visit_days" ||
    sort === "net_billed" ||
    sort === "outstanding";
  const column = sort === "address" || sort === "phone" || sort === "book_no" ? sort : "name";
  const ascending = c.req.query("dir") !== "desc";
  const picker = c.req.query("picker") === "1" && Boolean(q);
  const exporting = c.req.query("export") === "1";
  const notRecorded = c.req.query("filter") === "not-recorded";
  const hasBalance = c.req.query("filter") === "has-balance";
  if ((activitySort || hasBalance) && !picker) {
    if (exporting) {
      const denied = await denyUnlessAdmin(c);
      if (denied) return denied;
    }
    const loaded = await readAll<CustomerRow>((from, to) => {
      const ranked = supabaseAdmin
        .from("customers")
        .select("id, name, address, phone, book_no")
        .order(column, { ascending, nullsFirst: false })
        .order("id");
      if (notRecorded) ranked.eq("name", UNRECORDED_NAME);
      const filtered = q
        ? ranked.or(
            `name.ilike.${pattern},phone.ilike.${pattern},book_no.ilike.${pattern},address.ilike.${pattern}`,
          )
        : ranked;
      return filtered.range(from, to);
    });
    if (!loaded || loaded.truncated)
      return c.json({ error: "Could not load the full customer list for these filters." }, 500);
    const allRows = loaded.rows.map(toCustomer);
    const allActivity = await customerActivity(allRows.map((row) => row.id));
    if (!allActivity)
      return c.json({ error: "Could not calculate customer purchase activity." }, 500);
    const metric = (row: Customer) => {
      const entry = allActivity[row.id];
      if (sort === "bill_count") return entry?.billCount ?? 0;
      if (sort === "visit_days") return entry?.purchaseDays ?? 0;
      if (sort === "outstanding") return entry?.outstandingBalance ?? 0;
      if (sort === "net_billed") return entry?.billed ?? 0;
      return 0;
    };
    const matchingRows = hasBalance
      ? allRows.filter((row) => (allActivity[row.id]?.dueBillCount ?? 0) > 0)
      : allRows;
    matchingRows.sort((a, b) => {
      const difference = metric(a) - metric(b);
      if (difference !== 0) return ascending ? difference : -difference;
      return (
        a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id)
      );
    });
    const selected = exporting
      ? matchingRows
      : matchingRows.slice(pageRange(page).from, pageRange(page).to + 1);
    const activity = Object.fromEntries(selected.map((row) => [row.id, allActivity[row.id]]));
    return c.json({
      customers: selected,
      total: matchingRows.length,
      page: exporting ? 1 : page,
      activity,
    });
  }
  if (exporting) {
    const denied = await denyUnlessAdmin(c);
    if (denied) return denied;
    const loaded = await readAll<CustomerRow>((from, to) => {
      const ranked = supabaseAdmin
        .from("customers")
        .select("id, name, address, phone, book_no")
        .order(column, { ascending, nullsFirst: false })
        .order("id");
      if (notRecorded) ranked.eq("name", UNRECORDED_NAME);
      const filtered = q
        ? ranked.or(
            `name.ilike.${pattern},phone.ilike.${pattern},book_no.ilike.${pattern},address.ilike.${pattern}`,
          )
        : ranked;
      return filtered.range(from, to);
    });
    if (!loaded) return c.json({ error: "Could not load customers." }, 500);
    const exportRows = loaded.rows.map(toCustomer);
    const activity =
      c.req.query("activity") === "1"
        ? await customerActivity(exportRows.map(({ id }) => id))
        : undefined;
    if (c.req.query("activity") === "1" && !activity)
      return c.json({ error: "Could not calculate customer purchase activity." }, 500);
    return c.json({
      customers: exportRows,
      total: exportRows.length,
      page: 1,
      ...(activity ? { activity } : {}),
    });
  }
  const { from, to } = picker ? { from: 0, to: 199 } : pageRange(page);
  const ranked = supabaseAdmin
    .from("customers")
    .select("id, name, address, phone, book_no", { count: "exact" })
    .order(column, { ascending, nullsFirst: false })
    .order("id");
  if (notRecorded) ranked.eq("name", UNRECORDED_NAME);
  const fields = picker ? ["name", "phone", "book_no"] : ["name", "phone", "book_no", "address"];
  const filtered = q
    ? ranked.or(fields.map((field) => `${field}.ilike.${pattern}`).join(","))
    : ranked;
  const { data, error, count } = await filtered.range(from, to);
  if (error) return c.json({ error: "Could not load customers." }, 500);
  const rows = ((data ?? []) as CustomerRow[]).map(toCustomer);
  const activity =
    c.req.query("activity") === "1" && !picker
      ? await customerActivity(rows.map(({ id }) => id))
      : null;
  return c.json({ customers: rows, total: count ?? 0, page, activity });
});

async function customerActivity(
  ids: string[],
  includeBilled = true,
): Promise<Record<string, CustomerActivity> | null> {
  const hasRecords = await tailoringRecordsAvailable();
  const [bills, orders] = await Promise.all([
    readIn<{ id: string; customer_id: string; billed_on: string; status: string }>(
      ids,
      (chunk, from, to) =>
        supabaseAdmin
          .from("invoices")
          .select("id, customer_id, billed_on, status")
          .in("customer_id", chunk)
          .not("status", "in", "(draft,cancelled)")
          .order("id")
          .range(from, to),
    ),
    hasRecords
      ? readIn<{ customer_id: string; status: string }>(ids, (chunk, from, to) =>
          supabaseAdmin
            .from("stitching_orders")
            .select("customer_id, status")
            .eq("customer_record", false)
            .in("customer_id", chunk)
            .order("id")
            .range(from, to),
        )
      : [],
  ]);
  if (!bills || !orders) return null;
  const amounts = await readIn<{
    invoice_id: string;
    net: number | string;
    collected: number | string;
  }>(
    bills.map(({ id }) => id),
    (chunk, from, to) => supabaseAdmin.rpc("shop_bill_amounts", { p_ids: chunk }).range(from, to),
  );
  if (!amounts) return null;
  const totals = new Map(amounts.map((row) => [row.invoice_id, row]));
  const returns = includeBilled
    ? await readIn<{ invoice_id: string; amount: number | string }>(
        bills.map(({ id }) => id),
        (chunk, from, to) =>
          supabaseAdmin
            .from("payments")
            .select("invoice_id,amount")
            .in("invoice_id", chunk)
            .eq("mode", "SALES RETURN")
            .order("id")
            .range(from, to),
      )
    : [];
  if (!returns) return null;
  const billCustomer = new Map(bills.map((bill) => [bill.id, bill.customer_id]));
  const result: Record<string, CustomerActivity> = Object.fromEntries(
    ids.map((id) => [
      id,
      {
        purchaseDays: 0,
        billCount: 0,
        billed: 0,
        recordedReturns: 0,
        outstandingBalance: 0,
        dueBillCount: 0,
        firstPurchase: null,
        lastPurchase: null,
        orderCount: 0,
        openOrders: 0,
      },
    ]),
  );
  const purchaseDays = new Map<string, Set<string>>();
  for (const bill of bills) {
    const entry = result[bill.customer_id];
    if (!entry) continue;
    entry.billCount += 1;
    const days = purchaseDays.get(bill.customer_id) ?? new Set<string>();
    days.add(bill.billed_on);
    purchaseDays.set(bill.customer_id, days);
    entry.purchaseDays = days.size;
    const amount = totals.get(bill.id);
    const net = Number(amount?.net ?? 0);
    const balance = Math.round((net - Number(amount?.collected ?? 0)) * 100) / 100;
    if (includeBilled) entry.billed += Math.round(net * 100);
    if (balance > 0.001) {
      entry.outstandingBalance += Math.round(balance * 100);
      entry.dueBillCount += 1;
    }
    if (!entry.firstPurchase || bill.billed_on < entry.firstPurchase)
      entry.firstPurchase = bill.billed_on;
    if (!entry.lastPurchase || bill.billed_on > entry.lastPurchase)
      entry.lastPurchase = bill.billed_on;
  }
  for (const payment of returns) {
    const customerId = billCustomer.get(payment.invoice_id);
    if (customerId && result[customerId])
      result[customerId].recordedReturns += Math.round(Number(payment.amount) * 100);
  }
  for (const order of orders) {
    const entry = result[order.customer_id];
    if (!entry) continue;
    entry.orderCount += 1;
    if (["PENDING", "TRIAL", "READY"].includes(order.status)) entry.openOrders += 1;
  }
  for (const entry of Object.values(result)) {
    entry.billed /= 100;
    entry.recordedReturns /= 100;
    entry.outstandingBalance /= 100;
  }
  return result;
}

customers.get("/:id/measurement-cards", async (c) => {
  const id = c.req.param("id");
  const hasRecords = await tailoringRecordsAvailable();
  const cardFields = "id,order_no,ordered_on,stitching_product_id";
  const orders = await readAll((from, to) =>
    supabaseAdmin
      .from("stitching_orders")
      .select(hasRecords ? `${cardFields},wearer` : cardFields)
      .eq("customer_id", id)
      .order("ordered_on", { ascending: false })
      .order("created_at", { ascending: false })
      .order("id")
      .range(from, to)
      .overrideTypes<
        {
          id: string;
          order_no: string;
          ordered_on: string;
          stitching_product_id: string | null;
          wearer?: string | null;
        }[],
        { merge: false }
      >(),
  );
  if (!orders) return c.json({ error: "Could not load measurement cards." }, 500);
  const [names, rows] = await Promise.all([
    garmentNames(orders.rows.map((order) => order.stitching_product_id)),
    readIn(
      orders.rows.map((order) => order.id),
      (ids, from, to) =>
        supabaseAdmin
          .from("stitching_order_measurements")
          .select("order_id, label, value")
          .in("order_id", ids)
          .order("order_id")
          .order("sort_order")
          .order("id")
          .range(from, to),
    ),
  ]);
  if (!names || !rows) return c.json({ error: "Could not load measurement cards." }, 500);
  const byOrder = new Map<string, { label: string; value: string }[]>();
  for (const { order_id, label, value } of rows) {
    if (!label.trim() || !value.trim()) continue;
    const values = byOrder.get(order_id) ?? [];
    values.push({ label, value });
    byOrder.set(order_id, values);
  }
  const seen = new Set<string>();
  const cards = orders.rows.flatMap((order) => {
    const garment = order.stitching_product_id ?? "";
    const measurements = byOrder.get(order.id);
    const personName = order.wearer?.trim() || null;
    const key = `${garment}:${personName?.toLowerCase() ?? ""}`;
    if (!measurements || seen.has(key)) return [];
    seen.add(key);
    return [
      {
        id: order.id,
        orderNo: order.order_no,
        orderedOn: order.ordered_on,
        garment: names.get(garment) ?? "Other tailoring",
        productId: garment,
        personName,
        measurements,
      },
    ];
  });
  return c.json({ cards });
});

customers.get("/:id/measurement-profiles", async (c) => {
  const { data, error } = await supabaseAdmin
    .from("customer_measurement_profiles")
    .select("id, product_id, person_name, measurements")
    .eq("customer_id", c.req.param("id"))
    .order("person_name")
    .order("id")
    .limit(200);
  if (error?.code === "PGRST205" || error?.code === "42P01")
    return c.json({ available: false, profiles: [] });
  if (error) return c.json({ error: "Could not load family measurements." }, 500);
  return c.json({
    available: true,
    profiles: data.map((profile) => ({
      id: profile.id,
      productId: profile.product_id,
      personName: profile.person_name,
      measurements: profile.measurements,
    })),
  });
});

customers.post("/:id/measurement-profiles", async (c) => {
  const input = await familyMeasurementInput(c);
  if ("error" in input) return c.json(input, 400);
  const { error } = await supabaseAdmin
    .from("customer_measurement_profiles")
    .insert({ ...input.data, customer_id: c.req.param("id") });
  if (error?.code === "23505")
    return c.json({ error: "This person already has a card for that garment." }, 409);
  if (error) return c.json({ error: "Could not save the measurement card." }, 500);
  return c.json({ ok: true }, 201);
});

customers.patch("/:id/measurement-profiles/:profileId", async (c) => {
  const input = await familyMeasurementInput(c);
  if ("error" in input) return c.json(input, 400);
  const { data, error } = await supabaseAdmin
    .from("customer_measurement_profiles")
    .update({ ...input.data, updated_at: new Date().toISOString() })
    .eq("id", c.req.param("profileId"))
    .eq("customer_id", c.req.param("id"))
    .select("id")
    .maybeSingle();
  if (error?.code === "23505")
    return c.json({ error: "This person already has a card for that garment." }, 409);
  if (error) return c.json({ error: "Could not update the measurement card." }, 500);
  if (!data) return c.json({ error: "Measurement card not found for this customer." }, 404);
  return c.json({ ok: true });
});

customers.delete("/:id/measurement-profiles/:profileId", async (c) => {
  const { data, error } = await supabaseAdmin
    .from("customer_measurement_profiles")
    .delete()
    .eq("id", c.req.param("profileId"))
    .eq("customer_id", c.req.param("id"))
    .select("id")
    .maybeSingle();
  if (error) return c.json({ error: "Could not delete the measurement card." }, 500);
  if (!data) return c.json({ error: "Measurement card not found for this customer." }, 404);
  return c.json({ ok: true });
});

async function familyMeasurementInput(c: { req: { json: () => Promise<unknown> } }) {
  const parsed = familyMeasurementSchema.safeParse(await readJson(c));
  if (!parsed.success) return { error: zodMessage(parsed.error) };
  const measurements = cleanMeasurements(parsed.data.measurements);
  if (typeof measurements === "string") return { error: measurements };
  if (!measurements.length) return { error: "Add at least one measurement." };
  return {
    data: { person_name: parsed.data.personName, product_id: parsed.data.productId, measurements },
  };
}

customers.get("/:id/history", async (c) => {
  const exporting = c.req.query("export") === "1";
  if (exporting) {
    const denied = await denyUnlessAdmin(c);
    if (denied) return denied;
  }
  const id = c.req.param("id");
  const billPage = readPage(c.req.query("billsPage"));
  const orderPage = readPage(c.req.query("ordersPage"));
  const { data, error } = await supabaseAdmin
    .from("customers")
    .select("id, name, address, phone, book_no")
    .eq("id", id)
    .maybeSingle();
  if (error) return c.json({ error: "Could not load this customer." }, 500);
  if (!data) return c.json({ error: "Customer not found." }, 404);

  const hasRecords = await tailoringRecordsAvailable();
  const orderFields =
    "id,order_no,bag_no,stitching_product_id,ordered_on,delivery_on,status,amount";
  const orderSelection = hasRecords ? `${orderFields},customer_record` : orderFields;
  if (exporting) {
    const [billLoaded, orderLoaded, totals] = await Promise.all([
      readAll<BillRow>((from, to) =>
        supabaseAdmin
          .from("invoices")
          .select("id, bill_no, billed_on, status")
          .eq("customer_id", id)
          .order("billed_on", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to),
      ),
      readAll<OrderRow>((from, to) =>
        supabaseAdmin
          .from("stitching_orders")
          .select(orderSelection)
          .eq("customer_id", id)
          .order("ordered_on", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to)
          .overrideTypes<OrderRow[], { merge: false }>(),
      ),
      customerTotals(id),
    ]);
    if (!billLoaded || !orderLoaded || !totals)
      return c.json({ error: "Could not load this customer's history." }, 500);
    const detailed = await billDetails(billLoaded.rows);
    const garments = await garmentNames(orderLoaded.rows.map((row) => row.stitching_product_id));
    if (!detailed || !garments)
      return c.json({ error: "Could not load this customer's history." }, 500);
    return c.json({
      customer: toCustomer(data as CustomerRow),
      bills: billLoaded.rows.map((row) => detailed.get(row.id) ?? emptyBill(row)),
      billTotal: billLoaded.rows.length,
      billPage: 1,
      billed: totals.billed,
      collected: totals.collected,
      orders: orderLoaded.rows.map((row) =>
        toOrder(row, garments.get(row.stitching_product_id ?? "") ?? "", !hasRecords),
      ),
      orderTotal: orderLoaded.rows.length,
      orderPage: 1,
    });
  }

  const billsRange = pageRange(billPage);
  const ordersRange = pageRange(orderPage);
  const [bills, orders, totals, activityById, purchases] = await Promise.all([
    supabaseAdmin
      .from("invoices")
      .select("id, bill_no, billed_on, status", { count: "exact" })
      .eq("customer_id", id)
      .order("billed_on", { ascending: false })
      .order("id", { ascending: false })
      .range(billsRange.from, billsRange.to),
    supabaseAdmin
      .from("stitching_orders")
      .select(orderSelection, { count: "exact" })
      .eq("customer_id", id)
      .order("ordered_on", { ascending: false })
      .order("id", { ascending: false })
      .range(ordersRange.from, ordersRange.to),
    customerTotals(id),
    customerActivity([id], false),
    customerPurchases(id),
  ]);
  if (bills.error || orders.error || !totals)
    return c.json({ error: "Could not load this customer's history." }, 500);

  const billRows = (bills.data ?? []) as BillRow[];
  const orderRows = (orders.data ?? []) as unknown as OrderRow[];
  const detailed = await billDetails(billRows);
  const garments = await garmentNames(orderRows.map((row) => row.stitching_product_id));
  if (!detailed || !garments)
    return c.json({ error: "Could not load this customer's history." }, 500);

  const activity = activityById?.[id];
  return c.json({
    customer: toCustomer(data as CustomerRow),
    bills: billRows.map((row) => detailed.get(row.id) ?? emptyBill(row)),
    billTotal: bills.count ?? billRows.length,
    billPage,
    billed: totals.billed,
    collected: totals.collected,
    orders: orderRows.map((row) =>
      toOrder(row, garments.get(row.stitching_product_id ?? "") ?? "", !hasRecords),
    ),
    orderTotal: orders.count ?? orderRows.length,
    orderPage,
    activity: activity
      ? {
          purchaseDays: activity.purchaseDays,
          firstPurchase: activity.firstPurchase,
          lastPurchase: activity.lastPurchase,
          outstandingBalance: activity.outstandingBalance,
          dueBillCount: activity.dueBillCount,
          ...purchases,
          tailoringOrders: hasRecords
            ? { total: activity.orderCount, open: activity.openOrders }
            : null,
        }
      : null,
  });
});

customers.post("/", async (c) => {
  const parsed = customerSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  const duplicate = await phoneInUse(parsed.data.phone, null);
  if (duplicate === "error") return c.json({ error: "Could not check the phone number." }, 500);
  if (duplicate && !parsed.data.confirmDuplicate) {
    return c.json(
      { error: "This phone number is already on another customer. Save again to keep both." },
      409,
    );
  }
  const { data, error } = await supabaseAdmin
    .from("customers")
    .insert(toRow(parsed.data))
    .select("id, name, address, phone, book_no")
    .single();
  if (error || !data) return c.json({ error: "Could not save the customer." }, 500);
  return c.json({ customer: toCustomer(data as CustomerRow) }, 201);
});

customers.patch("/:id", async (c) => {
  const parsed = customerSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  const duplicate = await phoneInUse(parsed.data.phone, c.req.param("id"));
  if (duplicate === "error") return c.json({ error: "Could not check the phone number." }, 500);
  if (duplicate && !parsed.data.confirmDuplicate) {
    return c.json(
      { error: "This phone number is already on another customer. Save again to keep both." },
      409,
    );
  }
  const { data, error } = await supabaseAdmin
    .from("customers")
    .update(toRow(parsed.data))
    .eq("id", c.req.param("id"))
    .select("id, name, address, phone, book_no")
    .maybeSingle();
  if (error) return c.json({ error: "Could not update the customer." }, 500);
  if (!data) return c.json({ error: "Customer not found." }, 404);
  return c.json({ customer: toCustomer(data as CustomerRow) });
});

customers.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const [bills, orders] = await Promise.all([
    supabaseAdmin
      .from("invoices")
      .select("id", { count: "exact", head: true })
      .eq("customer_id", id),
    supabaseAdmin
      .from("stitching_orders")
      .select("id", { count: "exact", head: true })
      .eq("customer_id", id),
  ]);
  if (bills.error || orders.error) return c.json({ error: "Could not check this customer." }, 500);
  if ((bills.count ?? 0) > 0 || (orders.count ?? 0) > 0) {
    return c.json({ error: "This customer has bills or stitching orders." }, 400);
  }
  const { error } = await supabaseAdmin.from("customers").delete().eq("id", id);
  if (error) return c.json({ error: "Could not remove the customer." }, 500);
  return c.json({ ok: true });
});

async function phoneInUse(phone: string, exceptId: string | null): Promise<boolean | "error"> {
  const value = blankToNull(phone);
  if (!value) return false;
  const { data, error } = await supabaseAdmin
    .from("customers")
    .select("id")
    .eq("phone", value)
    .limit(5);
  if (error) return "error";
  return (data ?? []).some((row) => row.id !== exceptId);
}

function toRow(input: { name: string; address: string; phone: string; bookNo: string }) {
  return {
    name: input.name,
    address: blankToNull(input.address),
    phone: blankToNull(input.phone),
    book_no: blankToNull(input.bookNo),
  };
}

type BillRow = { id: string; bill_no: string; billed_on: string; status: string };
type OrderRow = {
  customer_record?: boolean;
  id: string;
  order_no: string;
  bag_no: string | null;
  stitching_product_id: string | null;
  ordered_on: string;
  delivery_on: string | null;
  status: string;
  amount: number | string;
};
type LineRow = {
  invoice_id: string;
  inventory_no: string;
  product_id: string;
  quantity: number | string;
  amount: number | string;
};
type PaymentRow = {
  invoice_id: string;
  paid_on: string;
  amount: number | string;
  mode: string | null;
};

function toCustomer(row: CustomerRow): Customer {
  return {
    id: row.id,
    name: row.name,
    address: row.address,
    phone: row.phone,
    bookNo: row.book_no,
  };
}

async function customerTotals(
  customerId: string,
): Promise<{ billed: number; collected: number } | null> {
  const { data, error } = await supabaseAdmin.rpc("shop_customer_totals", {
    p_customer_id: customerId,
  });
  if (error || !data?.[0]) return null;
  return {
    billed: round2(Number(data[0].billed)),
    collected: round2(Number(data[0].collected)),
  };
}

async function customerPurchases(customerId: string) {
  const [products, returns] = await Promise.all([
    readAll<{ product_id: string }>((from, to) =>
      supabaseAdmin
        .from("invoice_lines")
        .select("product_id,invoices!inner()")
        .eq("invoices.customer_id", customerId)
        .not("invoices.status", "in", "(draft,cancelled)")
        .neq("product_id", TAILORING_SERVICE_PRODUCT)
        .gt("quantity", 0)
        .order("id")
        .range(from, to),
    ),
    readAll<{ amount: number }>((from, to) =>
      supabaseAdmin
        .from("payments")
        .select("amount,invoices!inner()")
        .eq("invoices.customer_id", customerId)
        .not("invoices.status", "in", "(draft,cancelled)")
        .eq("mode", "SALES RETURN")
        .order("id")
        .range(from, to),
    ),
  ]);
  return {
    productsBought:
      products && !products.truncated
        ? new Set(products.rows.map((line) => line.product_id)).size
        : null,
    recordedReturns:
      returns && !returns.truncated
        ? returns.rows.reduce((sum, payment) => sum + Math.round(Number(payment.amount) * 100), 0) /
          100
        : null,
  };
}

async function billDetails(rows: BillRow[]): Promise<Map<string, CustomerBill> | null> {
  const bills = new Map<string, CustomerBill>();
  for (const row of rows) bills.set(row.id, emptyBill(row));
  if (rows.length === 0) return bills;
  const ids = rows.map((row) => row.id);
  const [lines, payments] = await Promise.all([
    readIn<LineRow>(ids, (chunk, from, to) =>
      supabaseAdmin
        .from("invoice_lines")
        .select("invoice_id, inventory_no, product_id, quantity, amount")
        .in("invoice_id", chunk)
        .order("id")
        .range(from, to),
    ),
    readIn<PaymentRow>(ids, (chunk, from, to) =>
      supabaseAdmin
        .from("payments")
        .select("invoice_id, paid_on, amount, mode")
        .in("invoice_id", chunk)
        .order("paid_on")
        .range(from, to),
    ),
  ]);
  if (!lines || !payments) return null;
  const names = await productNames(lines.map((row) => row.product_id));
  if (!names) return null;
  for (const line of lines) {
    const bill = bills.get(line.invoice_id);
    if (!bill) continue;
    const amount = round2(Number(line.amount));
    bill.lines.push({
      inventoryNo: line.inventory_no,
      productName: names.get(line.product_id) ?? "",
      quantity: Number(line.quantity),
      amount,
    });
    bill.total = round2(bill.total + amount);
  }
  for (const payment of payments) {
    const bill = bills.get(payment.invoice_id);
    if (!bill) continue;
    const amount = round2(Number(payment.amount));
    bill.payments.push({ paidOn: payment.paid_on, amount, mode: payment.mode ?? null });
    if (!isPendingPayment(payment.mode)) bill.collected = round2(bill.collected + amount);
  }
  for (const bill of bills.values()) {
    bill.balance = round2(bill.total - bill.collected);
    bill.status = paymentStatus(bill.total, bill.collected, bill.status);
  }
  return bills;
}

async function productNames(ids: string[]): Promise<Map<string, string> | null> {
  const names = new Map<string, string>();
  const rows = await readIn<{ id: string; name: string }>(ids, (chunk, from, to) =>
    supabaseAdmin.from("products").select("id, name").in("id", chunk).order("id").range(from, to),
  );
  if (!rows) return null;
  for (const row of rows) names.set(row.id, row.name);
  return names;
}

async function garmentNames(ids: (string | null)[]): Promise<Map<string, string> | null> {
  const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  const names = new Map<string, string>();
  if (unique.length === 0) return names;
  const { data, error } = await supabaseAdmin
    .from("stitching_products")
    .select("id, name")
    .in("id", unique);
  if (error) return null;
  for (const row of (data ?? []) as { id: string; name: string }[]) names.set(row.id, row.name);
  return names;
}

function emptyBill(row: BillRow): CustomerBill {
  return {
    id: row.id,
    billNo: row.bill_no,
    billedOn: row.billed_on,
    status: row.status,
    total: 0,
    collected: 0,
    balance: 0,
    lines: [],
    payments: [],
  };
}

function toOrder(row: OrderRow, garment: string, legacy: boolean): CustomerOrder {
  return {
    customerRecord: row.customer_record ?? legacy,
    id: row.id,
    orderNo: row.order_no,
    garment,
    bagNo: row.bag_no,
    orderedOn: row.ordered_on,
    deliveryOn: row.delivery_on,
    status: row.status,
    amount: round2(Number(row.amount)),
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

export { customers as customerRoutes };
