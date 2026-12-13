import { Hono } from "hono";
import { z } from "zod";
import type { LegacyPurchaseReceiptRow } from "@/integrations/supabase/types";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  barcodeNumbers,
  barcodeQuantitySchema,
  barcodeStartingSchema,
  groupPurchases,
  inventoryUpdateSchema,
  stockQuantitySchema,
  stockStatusSchema,
  stockReceiptSchema,
  kolkataBounds,
  quantityForUnit,
  slipPlan,
  zodMessage,
  type InventoryItem,
  type PurchaseLine,
  type PurchaseRow,
  type ProductStock,
} from "@/lib/inventory";
import { categoryGroupIds } from "@/lib/products";
import { shopToday } from "@/lib/sales";
import { denyUnlessAdmin, requireShop } from "@/server/guard";
import { pageRange, readPage } from "@/lib/paging";
import { readAll } from "@/server/read-all";
import { getCatalogue, type CatalogueProduct } from "@/server/catalogue-cache";
import { inventoryNumberLikePattern } from "@/server/inventory-number";
import { sharedLotInventoryNumbers } from "@/lib/shared-lot-inventory";

type Env = { Variables: { userId: string } };

// These legacy lot numbers share one barcode for their full quantity. The stock
// row itself remains the billing unit, so each sale reduces this same row.
type ItemRow = {
  id: string;
  inventory_no: string;
  product_id: string;
  quantity: number | string;
  status: string;
  stock_verified_at?: string | null;
  stock_verified_quantity?: number | string | null;
};

function sortInventoryQuery<
  T extends { order: (column: string, options?: { ascending?: boolean }) => T },
>(query: T, sort: string): T {
  switch (sort) {
    case "oldest":
      return query.order("created_at", { ascending: true }).order("id", { ascending: true });
    case "number-asc":
      return query.order("inventory_no", { ascending: true }).order("id", { ascending: true });
    case "number-desc":
      return query.order("inventory_no", { ascending: false }).order("id", { ascending: false });
    case "quantity-desc":
      return query
        .order("quantity", { ascending: false })
        .order("inventory_no", { ascending: true });
    case "quantity-asc":
      return query
        .order("quantity", { ascending: true })
        .order("inventory_no", { ascending: true });
    case "status-asc":
      return query.order("status", { ascending: true }).order("inventory_no", { ascending: true });
    case "latest":
    default:
      return query.order("created_at", { ascending: false }).order("id", { ascending: false });
  }
}

const inventory = new Hono<Env>();
inventory.use("*", requireShop);

async function pricesForNumbers(
  numbers: string[],
  fallbackPrice: number,
  catalogue: Map<string, CatalogueProduct>,
): Promise<{ number: string; price: number }[] | string | null> {
  const { data, error } = await supabaseAdmin
    .from("inventory_items")
    .select("inventory_no, product_id, status")
    .in("inventory_no", numbers);
  if (error) return null;
  const retired = (data ?? []).find((row) => row.status === "retired");
  if (retired) return retired.inventory_no;
  const prices = new Map(
    (data ?? []).flatMap((row) => {
      const product = catalogue.get(row.product_id);
      return product ? [[row.inventory_no, product.price] as const] : [];
    }),
  );
  return numbers.map((number) => ({ number, price: prices.get(number) ?? fallbackPrice }));
}

inventory.get("/barcodes", async (c) => {
  const rawQuantity = c.req.query("quantity");
  const parsedStarting = barcodeStartingSchema.safeParse({
    starting: c.req.query("starting") ?? "",
  });
  if (!parsedStarting.success) return c.json({ error: zodMessage(parsedStarting.error) }, 400);
  let quantity: number | undefined;
  if (rawQuantity !== undefined) {
    const parsedQuantity = barcodeQuantitySchema.safeParse({ quantity: Number(rawQuantity) });
    if (!parsedQuantity.success) return c.json({ error: zodMessage(parsedQuantity.error) }, 400);
    quantity = parsedQuantity.data.quantity;
  }
  const starting = parsedStarting.data.starting;
  const code = starting.toUpperCase();
  const catalogue = await loadCatalogue();
  if (!catalogue) return c.json({ error: "Could not load product prices." }, 500);

  let { data: stock, error: stockError } = await supabaseAdmin
    .from("inventory_items")
    .select("inventory_no, product_id, quantity, received_quantity, status")
    .eq("inventory_no", starting)
    .maybeSingle();
  if (!stockError && !stock) {
    ({ data: stock, error: stockError } = await supabaseAdmin
      .from("inventory_items")
      .select("inventory_no, product_id, quantity, received_quantity, status")
      .ilike("inventory_no", inventoryNumberLikePattern(starting))
      .maybeSingle());
  }
  if (stockError) return c.json({ error: "Could not look up that inventory number." }, 500);

  if (stock?.status === "retired")
    return c.json({ error: `Inventory number ${stock.inventory_no} is retired.` }, 400);

  if (stock) {
    const product = catalogue.get(stock.product_id);
    if (!product) return c.json({ error: "Could not load selling prices for these labels." }, 500);
    const stockQuantity = Number(stock.quantity);
    if (
      sharedLotInventoryNumbers.has(stock.inventory_no.toUpperCase()) ||
      (product.unit === "NO" && Number(stock.received_quantity) > 1)
    ) {
      const availableLabels = Math.floor(stockQuantity);
      const count = quantity ?? (availableLabels > 0 ? 1 : 0);
      if (count <= 0) return c.json({ error: "No stock remains on this inventory number." }, 400);
      if (count > availableLabels)
        return c.json({ error: `This inventory number has ${availableLabels} units available.` }, 400);
      const label = { number: stock.inventory_no, price: product.price };
      const labels = Array.from({ length: count }, () => label);
      return c.json({ numbers: labels.map((entry) => entry.number), labels });
    }
    // Stock measured in metres keeps the same barcode for every label.
    if (product.unit === "MT" || product.groupName === "FABRICS") {
      const count = quantity ?? (stockQuantity > 0 ? 1 : 0);
      if (count === 0)
        return c.json(
          { error: "No stock remains. Enter a manual label count to reprint this barcode." },
          400,
        );
      const label = { number: stock.inventory_no, price: product.price };
      const labels = Array.from({ length: count }, () => label);
      return c.json({ numbers: labels.map((entry) => entry.number), labels });
    }
    const labelCount = quantity ?? (stockQuantity > 0 ? 1 : 0);
    if (labelCount <= 0) {
      return c.json(
        { error: "No stock remains. Enter a manual label count to reprint this barcode." },
        400,
      );
    }
    if (labelCount > 200) {
      return c.json(
        {
          error: `This inventory number has ${labelCount} NO. Enter up to 200 labels at a time.`,
        },
        400,
      );
    }
    if (labelCount === 1) {
      return c.json({
        numbers: [stock.inventory_no],
        labels: [{ number: stock.inventory_no, price: product.price }],
      });
    }
    const numbers = barcodeNumbers(stock.inventory_no, labelCount);
    if (numbers.length !== labelCount) {
      return c.json({ error: "This inventory number cannot count up for more labels." }, 400);
    }
    const variants = [...new Set(numbers.flatMap((number) => [number, number.toUpperCase(), number.toLowerCase()]))];
    const { data: rangeRows, error: rangeError } = await supabaseAdmin
      .from("inventory_items")
      .select("inventory_no, product_id, quantity, status")
      .in("inventory_no", variants);
    if (rangeError) return c.json({ error: "Could not verify the barcode range." }, 500);
    const byNumber = new Map((rangeRows ?? []).map((row) => [row.inventory_no.toUpperCase(), row]));
    const unavailable = numbers.find((number) => {
      const row = byNumber.get(number.toUpperCase());
      return !row || row.status !== "available" || Number(row.quantity) <= 0;
    });
    if (unavailable)
      return c.json({ error: `Barcode range reaches ${unavailable}, which has no available stock. Use a product code to select saved labels.` }, 400);
    const otherProduct = numbers.find((number) => byNumber.get(number.toUpperCase())?.product_id !== stock.product_id);
    if (otherProduct)
      return c.json(
        { error: `Barcode range reaches ${otherProduct}, assigned to another product. Use a product code to select saved labels.` },
        400,
      );
    const labels = numbers.map((number) => ({ number: byNumber.get(number.toUpperCase())!.inventory_no, price: product.price }));
    return c.json({ numbers: labels.map((item) => item.number), labels });
  }

  let numbers: string[] = [];
  let items = new Map<string, string>();
  // Manual ranges starting at an individual piece still print distinct existing barcodes.
  if (quantity !== undefined) {
    numbers = barcodeNumbers(starting, quantity);
    if (numbers.length === quantity) {
      const variants = [
        ...new Set(
          numbers.flatMap((number) => [number, number.toUpperCase(), number.toLowerCase()]),
        ),
      ];
      const { data, error } = await supabaseAdmin
        .from("inventory_items")
        .select("inventory_no, product_id, status")
        .in("inventory_no", variants);
      if (error) return c.json({ error: "Could not load inventory for these labels." }, 500);
      const retired = (data ?? []).find((item) => item.status === "retired");
      if (retired)
        return c.json(
          { error: `This label range includes retired inventory number ${retired.inventory_no}.` },
          400,
        );
      const matched = new Map((data ?? []).map((item) => [item.inventory_no.toUpperCase(), item]));
      const unavailable = numbers.find((number) => {
        const item = matched.get(number.toUpperCase());
        return !item || item.status !== "available" || Number(item.quantity) <= 0;
      });
      if (unavailable)
        return c.json(
          { error: `Barcode range reaches ${unavailable}, which has no available stock. Use a product code to select saved labels.` },
          400,
        );
      const productIds = new Set(numbers.map((number) => matched.get(number.toUpperCase())?.product_id));
      if (productIds.size !== 1)
        return c.json(
          { error: "This barcode range reaches another product. Use the product code to print that product's saved inventory numbers." },
          400,
        );
      numbers = numbers.map((number) => matched.get(number.toUpperCase())?.inventory_no ?? number);
      items = new Map((data ?? []).map((item) => [item.inventory_no, item.product_id]));
    }
  }

  if (numbers.length === 0 || numbers.some((number) => !items.has(number))) {
    const { data: product, error: productError } = await supabaseAdmin
      .from("products")
      .select("id")
      .eq("code", code)
      .maybeSingle();
    if (productError) return c.json({ error: "Could not look up that product code." }, 500);
    if (product) {
      const inventory = supabaseAdmin
        .from("inventory_items")
        .select("inventory_no, product_id, status")
        .eq("product_id", product.id)
        .eq("status", "available")
        .gt("quantity", 0)
        .order("inventory_no")
        .order("id");
      const { data, error } =
        quantity === undefined
          ? await inventory.limit(201)
          : await inventory.limit(quantity);
      if (error) return c.json({ error: "Could not load this product's inventory labels." }, 500);
      const rows = data ?? [];
      if (rows.length === 0)
        return c.json({ error: `No inventory labels found for product code ${code}.` }, 404);
      if (rows.length > 200)
        return c.json({ error: "Enter up to 200 labels at a time for this product." }, 400);
      numbers = rows.map((item) => item.inventory_no);
      items = new Map(rows.map((item) => [item.inventory_no, item.product_id]));
    } else if (numbers.length > 0) {
      const missing = numbers.filter((number) => !items.has(number));
      const sample = missing.slice(0, 5).join(", ");
      const more = missing.length > 5 ? ` and ${missing.length - 5} more` : "";
      return c.json({ error: `Inventory numbers not found: ${sample}${more}.` }, 400);
    } else {
      return c.json({ error: "Enter a valid product code or inventory number." }, 404);
    }
  }

  const labels = numbers.flatMap((number) => {
    const product = catalogue.get(items.get(number) ?? "");
    return product ? [{ number, price: product.price }] : [];
  });
  if (labels.length !== numbers.length) {
    return c.json({ error: "Could not load selling prices for these labels." }, 500);
  }
  return c.json({ numbers, labels });
});

async function legacyPurchases(): Promise<LegacyPurchaseReceiptRow[] | null> {
  const first = await supabaseAdmin
    .from("legacy_purchase_receipts")
    .select("*")
    .order("legacy_id")
    .range(0, 999);
  if (first.error?.code === "PGRST205" || first.error?.code === "42P01") return [];
  if (first.error || !first.data) return null;
  const loaded = await readAll<LegacyPurchaseReceiptRow>((from, to) =>
    from === 0
      ? Promise.resolve(first)
      : supabaseAdmin
          .from("legacy_purchase_receipts")
          .select("*")
          .order("legacy_id")
          .range(from, to),
  );
  return loaded && !loaded.truncated ? loaded.rows : null;
}

function coversInventory(row: LegacyPurchaseReceiptRow, number: string): boolean {
  const first = row.first_inventory_no;
  const last = row.last_inventory_no;
  if (number === first || number === last) return true;
  return (
    /^IN\d+$/.test(number) &&
    /^IN\d+$/.test(first) &&
    /^IN\d+$/.test(last) &&
    first.length === number.length &&
    last.length === number.length &&
    first < number &&
    number < last
  );
}

inventory.get("/purchases", async (c) => {
  const from = c.req.query("from") || shopToday();
  const to = c.req.query("to") || from;
  const bounds = kolkataBounds(from, to);
  if (!bounds) return c.json({ error: "Enter a from date and a to date." }, 400);
  const [catalogue, legacy, loaded] = await Promise.all([
    loadCatalogue(),
    legacyPurchases(),
    readAll((from, to) =>
      supabaseAdmin
        .from("inventory_items")
        .select(
          "inventory_no, product_id, received_quantity, created_at, supplier_name, supplier_bill_no, cost",
        )
        .gte("created_at", bounds.start)
        .lt("created_at", bounds.end)
        .order("created_at")
        .order("id")
        .range(from, to),
    ),
  ]);
  if (!catalogue || !legacy || !loaded) return c.json({ error: "Could not load purchases." }, 500);

  const covered = new Map<string, LegacyPurchaseReceiptRow[]>();
  for (const row of legacy) {
    const ranges = covered.get(row.product_code) ?? [];
    ranges.push(row);
    covered.set(row.product_code, ranges);
  }

  const stockRows: PurchaseRow[] = [];
  for (const row of loaded.rows) {
    const code = catalogue.get(row.product_id)?.code;
    const number = row.inventory_no.trim().toUpperCase();
    if (code && covered.get(code)?.some((receipt) => coversInventory(receipt, number))) continue;
    stockRows.push({
      createdAt: row.created_at,
      inventoryNo: row.inventory_no,
      productId: row.product_id,
      quantity: Number(row.received_quantity),
      supplierName: row.supplier_name ?? "",
      supplierBillNo: row.supplier_bill_no ?? "",
      cost: row.cost == null ? null : Number(row.cost),
    });
  }
  const purchases = [...groupPurchases(stockRows, catalogue)];
  for (const row of legacy) {
    if (row.purchased_on < from || row.purchased_on > to) continue;
    purchases.push({
      legacyId: row.legacy_id,
      date: row.purchased_on,
      productId: `legacy:${row.legacy_id}`,
      productCode: row.product_code,
      groupName: row.group_name,
      productName: row.product_name,
      quantity: Number(row.quantity),
      unit: row.unit,
      inventoryNos: [],
      inventoryRange: [row.first_inventory_no, row.last_inventory_no],
      supplierName: "",
      supplierBillNo: "",
      cost: null,
    } satisfies PurchaseLine);
  }
  purchases.sort(
    (a, b) =>
      b.date.localeCompare(a.date) ||
      (b.legacyId ?? 0) - (a.legacyId ?? 0) ||
      a.productCode.localeCompare(b.productCode),
  );
  return c.json({ purchases, truncated: loaded.truncated });
});

inventory.get("/products", async (c) => {
  let search = (c.req.query("q") ?? "").trim().slice(0, 80);
  let stock = c.req.query("stock") ?? "all";
  const groupId = c.req.query("groupId") || null;
  if (groupId && !z.string().uuid().safeParse(groupId).success) {
    return c.json({ error: "Choose a valid category." }, 400);
  }
  if (search.toLowerCase() === "sold out") {
    search = "";
    stock = "sold-out";
  }
  if (!["all", "available", "sold-out"].includes(stock)) {
    return c.json({ error: "Choose a valid stock status." }, 400);
  }
  const page = readPage(c.req.query("page"));
  const { data, error } = await supabaseAdmin.rpc("shop_stock_by_product", {
    p_search: search,
    p_category_id: groupId,
    p_stock: stock,
    p_page: page,
  });
  if (error || !data) return c.json({ error: "Could not load stock by product." }, 500);
  return c.json(data as { products: ProductStock[]; total: number });
});

inventory.get("/summary", async (c) => {
  const { data, error } = await supabaseAdmin.rpc("shop_inventory_summary");
  if (error || !data) return c.json({ error: "Could not load current stock." }, 500);
  const summary = data as unknown as {
    groups: { id: string; name: string; quantity: number; amount: number }[];
    slips: number;
    quantity: number;
  };
  return c.json(summary);
});

inventory.get("/verification/count", async (c) => {
  const { data, error } = await supabaseAdmin
    .from("stock_count_rounds")
    .select("started_at")
    .order("started_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return c.json({ error: "Could not load the stock count." }, 500);
  return c.json({ startedAt: data?.started_at ?? null });
});

inventory.post("/verification/count", async (c) => {
  const denied = await denyUnlessAdmin(c, "Only an admin can start a new stock count.");
  if (denied) return denied;
  const body = (await readJson(c)) as { expectedStart?: unknown } | null;
  const expectedStart = body?.expectedStart;
  if (
    expectedStart !== null &&
    (typeof expectedStart !== "string" || !Number.isFinite(Date.parse(expectedStart)))
  ) {
    return c.json({ error: "Reload the stock count before starting a new one." }, 400);
  }
  const { data, error } = await supabaseAdmin.rpc("start_stock_count", {
    actor: c.get("userId"),
    expected_start: expectedStart,
  });
  if (error?.code === "40001")
    return c.json({ error: "Another admin already started a count. Refresh and try again." }, 409);
  if (error) return c.json({ error: "Could not start a stock count." }, 500);
  return c.json({ startedAt: data });
});

type ReportRow =
  import("@/integrations/supabase/types").Database["public"]["Views"]["stock_verification_report"]["Row"];
const toReportItem = (row: ReportRow): InventoryItem => ({
  id: row.id,
  inventoryNo: row.inventory_no,
  productId: row.product_id,
  productCode: row.product_code,
  productName: row.product_name,
  groupName: row.group_name,
  unit: row.unit === "MT" ? "MT" : "NO",
  price: Number(row.price),
  quantity: Number(row.quantity),
  status: row.status,
  verifiedAt: row.stock_verified_at,
  verifiedQuantity:
    row.stock_verified_quantity == null ? null : Number(row.stock_verified_quantity),
});

inventory.get("/verification/lookup", async (c) => {
  const number = c.req.query("number")?.trim() ?? "";
  if (!number || number.length > 40)
    return c.json({ error: "Enter a valid inventory number." }, 400);
  const lookup = (value: string) =>
    supabaseAdmin
      .from("stock_verification_report")
      .select("*")
      .eq("inventory_no", value)
      .maybeSingle();
  let { data, error } = await lookup(number);
  if (!error && !data) {
    ({ data, error } = await supabaseAdmin
      .from("stock_verification_report")
      .select("*")
      .ilike("inventory_no", inventoryNumberLikePattern(number))
      .maybeSingle());
  }
  if (error) return c.json({ error: "Could not look up stock." }, 500);
  return c.json({ item: data ? toReportItem(data) : null });
});

inventory.get("/verification", async (c) => {
  const verified = c.req.query("view") === "verified";
  const search = (c.req.query("q") ?? "")
    .trim()
    .slice(0, 80)
    .replace(/[%_,.()*"\\]/g, "");
  const page = readPage(c.req.query("page"), 2_000_000);
  const query = () => {
    const selected = supabaseAdmin
      .from("stock_verification_report")
      .select("*", { count: "exact" });
    const filtered = verified
      ? selected.not("stock_verified_at", "is", null)
      : selected.eq("status", "available").is("stock_verified_at", null);
    if (search) {
      filtered.or(
        ["inventory_no", "product_code", "product_name", "group_name", "status"]
          .map((column) => `${column}.ilike.%${search}%`)
          .join(","),
      );
    }
    return filtered.order("inventory_no").order("id");
  };
  if (c.req.query("export") === "1") {
    const loaded = await readAll<ReportRow>((from, to) => query().range(from, to));
    if (!loaded) return c.json({ error: "Could not load stock verification." }, 500);
    if (loaded.truncated)
      return c.json({ error: "Too many rows to export. Narrow the search and try again." }, 400);
    return c.json({ items: loaded.rows.map(toReportItem) });
  }
  const { from, to } = pageRange(page);
  const { data, count, error } = await query().range(from, to);
  if (error) return c.json({ error: "Could not load stock verification." }, 500);
  return c.json({ items: (data ?? []).map(toReportItem), total: count ?? 0 });
});

inventory.get("/", async (c) => {
  const exporting = c.req.query("export") === "1";
  if (exporting) {
    const denied = await denyUnlessAdmin(c);
    if (denied) return denied;
  }
  const q = (c.req.query("q") ?? "").trim().slice(0, 80);
  const groupId = c.req.query("groupId") ?? "";
  const productId = c.req.query("productId") ?? "";
  const filter = c.req.query("status");
  const availableOnly = c.req.query("available") === "1" || filter === "available";
  const soldOnly = filter === "sold";
  const sort = c.req.query("sort") ?? "latest";
  const page = readPage(c.req.query("page"));
  const loadedCatalogue = await getCatalogue();
  if (!loadedCatalogue) return c.json({ error: "Could not load products." }, 500);
  const catalogue = new Map(loadedCatalogue.products.map((product) => [product.id, product]));
  const groups = groupId
    ? c.req.query("directGroup") === "1"
      ? [groupId]
      : categoryGroupIds(loadedCatalogue.groups, groupId)
    : null;

  const safe = q.replace(/[%_,.()]/g, "").toLowerCase();
  if (q && !safe) return c.json({ items: [], total: 0, page });
  const nameMatches = safe
    ? [...catalogue.values()]
        .filter(
          (product) =>
            matches(product, safe) &&
            (!groups || groups.includes(product.groupId)) &&
            (!productId || product.id === productId),
        )
        .slice(0, 40)
        .map((product) => product.id)
    : [];

  const stockColumns =
    "id, inventory_no, product_id, quantity, status, stock_verified_at, stock_verified_quantity";
  const stockQuery = () => {
    const selected = supabaseAdmin
      .from("inventory_items")
      .select(groups ? `${stockColumns},category_product:products!inner()` : stockColumns, {
        count: "exact",
      })
      .neq("status", "retired");
    const statused = availableOnly
      ? selected.eq("status", "available")
      : soldOnly
        ? selected.eq("status", "sold")
        : selected;
    const category = groups ? statused.in("category_product.group_id", groups) : statused;
    const scoped = productId ? category.eq("product_id", productId) : category;
    const searched = !safe
      ? scoped
      : nameMatches.length > 0
        ? scoped.or(`inventory_no.ilike.%${safe}%,product_id.in.(${nameMatches.join(",")})`)
        : scoped.ilike("inventory_no", `%${safe}%`);
    return sortInventoryQuery(searched, sort);
  };
  if (exporting) {
    const loaded = await readAll<ItemRow>((from, to) =>
      stockQuery().range(from, to).overrideTypes<ItemRow[], { merge: false }>(),
    );
    if (!loaded) return c.json({ error: "Could not load stock." }, 500);
    const rows = loaded.rows.flatMap((row) => {
      const product = catalogue.get(row.product_id);
      return product ? [toItem(row, product)] : [];
    });
    return c.json({ items: rows, total: rows.length, page: 1 });
  }
  const { from, to } = pageRange(page);
  const { data, error, count } = await stockQuery()
    .range(from, to)
    .overrideTypes<ItemRow[], { merge: false }>();
  if (error) return c.json({ error: "Could not load stock." }, 500);
  const rows = (data ?? []).flatMap((row) => {
    const product = catalogue.get(row.product_id);
    return product ? [toItem(row, product)] : [];
  });
  return c.json({ items: rows, total: count ?? rows.length, page });
});

inventory.post("/", async (c) => {
  const parsed = stockReceiptSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  const catalogue = await loadCatalogue();
  const product = catalogue?.get(parsed.data.productId);
  if (!product) return c.json({ error: "Choose a product." }, 400);
  const quantityError = quantityForUnit(product.unit, parsed.data.quantity);
  if (quantityError) return c.json({ error: quantityError }, 400);

  const requested = parsed.data.inventoryNo ?? "";
  const plan = slipPlan(product.unit, parsed.data.quantity, requested);
  if (typeof plan === "string") return c.json({ error: plan }, 400);
  const supplierName = parsed.data.supplierName || null;
  const supplierBillNo = parsed.data.supplierBillNo || null;
  const cost = parsed.data.cost ?? null;
  const { data, error } = requested
    ? await supabaseAdmin
        .from("inventory_items")
        .insert({
          inventory_no: requested,
          product_id: product.id,
          quantity: plan.each,
          received_quantity: plan.each,
          status: "available",
          supplier_name: supplierName,
          supplier_bill_no: supplierBillNo,
          cost,
        })
        .select("id, inventory_no, product_id, quantity, status")
    : await supabaseAdmin.rpc("shop_add_stock", {
        p_product_id: product.id,
        p_count: plan.count,
        p_quantity: plan.each,
        p_cost: cost,
        p_supplier_name: supplierName,
        p_supplier_bill_no: supplierBillNo,
      });
  if (isDuplicate(error))
    return c.json({ error: "Inventory numbers changed. Check the number and try again." }, 409);
  if (error || !data?.length) return c.json({ error: "Could not add stock." }, 500);
  const items = data.map((row) => toItem(row, product));
  return c.json({ item: items[0], items }, 201);
});

inventory.post("/:id/verify", async (c) => {
  const id = c.req.param("id");
  const existing = await supabaseAdmin
    .from("inventory_items")
    .select("quantity, product_id")
    .eq("id", id)
    .maybeSingle();
  if (existing.error) return c.json({ error: "Could not check stock." }, 500);
  if (!existing.data) return c.json({ error: "Stock row not found." }, 404);
  const catalogue = await loadCatalogue();
  const product = catalogue?.get(existing.data.product_id);
  if (!product) return c.json({ error: "Could not load the product." }, 500);
  const { data, error } = await supabaseAdmin
    .from("inventory_items")
    .update({
      stock_verified_at: new Date().toISOString(),
      stock_verified_quantity: existing.data.quantity,
    })
    .eq("id", id)
    .eq("quantity", existing.data.quantity)
    .eq("product_id", existing.data.product_id)
    .select(
      "id, inventory_no, product_id, quantity, status, stock_verified_at, stock_verified_quantity",
    )
    .maybeSingle();
  if (error) return c.json({ error: "Could not record the stock scan." }, 500);
  if (!data)
    return c.json({ error: "Stock changed during the scan. Look it up and try again." }, 409);
  return c.json({ item: toItem(data as ItemRow, product) });
});

inventory.patch("/:id/stock-status", async (c) => {
  const body = (await readJson(c)) as { status?: unknown } | null;
  const parsed = stockStatusSchema.safeParse(body?.status);
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  const { data, error } = await supabaseAdmin
    .from("inventory_items")
    .update({ status: parsed.data })
    .eq("id", c.req.param("id"))
    .select(
      "id, inventory_no, product_id, quantity, status, stock_verified_at, stock_verified_quantity",
    )
    .maybeSingle();
  if (error) return c.json({ error: "Could not update stock status." }, 500);
  if (!data) return c.json({ error: "Stock row not found." }, 404);
  const catalogue = await loadCatalogue();
  const product = catalogue?.get(data.product_id);
  if (!product) return c.json({ error: "Could not load the product." }, 500);
  return c.json({ item: toItem(data as ItemRow, product) });
});

inventory.patch("/:id/stock-quantity", async (c) => {
  const parsed = stockQuantitySchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  const id = c.req.param("id");
  const existing = await supabaseAdmin
    .from("inventory_items")
    .select("product_id")
    .eq("id", id)
    .maybeSingle();
  if (existing.error) return c.json({ error: "Could not check stock." }, 500);
  if (!existing.data) return c.json({ error: "Stock row not found." }, 404);
  const catalogue = await loadCatalogue();
  const product = catalogue?.get(existing.data.product_id);
  if (!product) return c.json({ error: "Could not load the product." }, 500);
  const quantityError = quantityForUnit(product.unit, parsed.data.quantity);
  if (quantityError) return c.json({ error: quantityError }, 400);
  const used = await lineCount(id);
  if (used === null) return c.json({ error: "Could not check this stock row." }, 500);
  if (used > 0)
    return c.json(
      { error: "This number is already on a bill. Change the quantity from the bill." },
      400,
    );
  const { data, error } = await supabaseAdmin
    .from("inventory_items")
    .update({
      quantity: parsed.data.quantity,
      status: parsed.data.quantity > 0 ? "available" : "sold",
      stock_verified_quantity: parsed.data.quantity,
      stock_verified_at: new Date().toISOString(),
    })
    .eq("id", id)
    .select(
      "id, inventory_no, product_id, quantity, status, stock_verified_at, stock_verified_quantity",
    )
    .maybeSingle();
  if (error) return c.json({ error: "Could not update stock quantity." }, 500);
  if (!data) return c.json({ error: "Stock row not found." }, 404);
  return c.json({ item: toItem(data as ItemRow, product) });
});

inventory.patch("/:id", async (c) => {
  const parsed = inventoryUpdateSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  const id = c.req.param("id");
  const catalogue = await loadCatalogue();
  const product = catalogue?.get(parsed.data.productId);
  if (!product) return c.json({ error: "Choose a product." }, 400);
  const quantityError = quantityForUnit(product.unit, parsed.data.quantity);
  if (quantityError) return c.json({ error: quantityError }, 400);
  if (!parsed.data.inventoryNo) return c.json({ error: "Enter an inventory number." }, 400);

  const used = await lineCount(id);
  if (used === null) return c.json({ error: "Could not check this stock row." }, 500);
  if (used > 0) {
    const current = await supabaseAdmin
      .from("inventory_items")
      .select("inventory_no, product_id, quantity")
      .eq("id", id)
      .maybeSingle();
    if (current.error) return c.json({ error: "Could not check this stock row." }, 500);
    if (!current.data) return c.json({ error: "Stock row not found." }, 404);
    const sameQuantity = Math.abs(Number(current.data.quantity) - parsed.data.quantity) <= 0.0001;
    if (
      current.data.inventory_no !== parsed.data.inventoryNo ||
      current.data.product_id !== product.id ||
      !sameQuantity
    ) {
      return c.json(
        { error: "This number is already on a bill. Change the quantity from the bill." },
        400,
      );
    }
  }

  const { data, error } = await supabaseAdmin
    .from("inventory_items")
    .update({
      inventory_no: parsed.data.inventoryNo,
      product_id: product.id,
      quantity: parsed.data.quantity,
      status: parsed.data.quantity > 0 ? "available" : "sold",
      ...(used === 0 ? { received_quantity: parsed.data.quantity } : {}),
      ...(parsed.data.supplierName ? { supplier_name: parsed.data.supplierName } : {}),
      ...(parsed.data.supplierBillNo ? { supplier_bill_no: parsed.data.supplierBillNo } : {}),
      ...(parsed.data.cost !== undefined ? { cost: parsed.data.cost } : {}),
    })
    .eq("id", id)
    .select(
      "id, inventory_no, product_id, quantity, status, stock_verified_at, stock_verified_quantity",
    )
    .maybeSingle();
  if (isDuplicate(error)) return c.json({ error: "That inventory number is already used." }, 400);
  if (error) return c.json({ error: "Could not update stock." }, 500);
  if (!data) return c.json({ error: "Stock row not found." }, 404);
  return c.json({ item: toItem(data as ItemRow, product) });
});

inventory.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const used = await lineCount(id);
  if (used === null) return c.json({ error: "Could not check this stock row." }, 500);
  if (used > 0) return c.json({ error: "This number is already on a bill." }, 400);
  const { error } = await supabaseAdmin.from("inventory_items").delete().eq("id", id);
  if (error) return c.json({ error: "Could not remove this stock row." }, 500);
  return c.json({ ok: true });
});

async function loadCatalogue(): Promise<Map<string, CatalogueProduct> | null> {
  const loaded = await getCatalogue();
  return loaded ? new Map(loaded.products.map((product) => [product.id, product])) : null;
}

function matches(product: CatalogueProduct, q: string): boolean {
  const needle = q.toLowerCase();
  return product.name.toLowerCase().includes(needle) || product.code.toLowerCase().includes(needle);
}

async function lineCount(id: string): Promise<number | null> {
  const { count, error } = await supabaseAdmin
    .from("invoice_lines")
    .select("id", { count: "exact", head: true })
    .eq("inventory_item_id", id);
  if (error) return null;
  return count ?? 0;
}

function isDuplicate(error: { code?: string } | null): boolean {
  return error?.code === "23505";
}

function toItem(row: ItemRow, product: CatalogueProduct): InventoryItem {
  return {
    id: row.id,
    inventoryNo: row.inventory_no,
    productId: product.id,
    productCode: product.code,
    productName: product.name,
    groupName: product.groupName,
    unit: product.unit,
    price: product.price,
    quantity: Number(row.quantity),
    status: row.status,
    verifiedAt: row.stock_verified_at ?? null,
    verifiedQuantity:
      row.stock_verified_quantity == null ? null : Number(row.stock_verified_quantity),
  };
}

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

export { inventory as inventoryRoutes };
