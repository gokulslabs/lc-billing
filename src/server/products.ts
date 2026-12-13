import { Hono } from "hono";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  categoryGroupIds,
  nextProductCode,
  productGroupSchema,
  productSchema,
  productSort,
  zodMessage,
  type CategoryStock,
  type Product,
  type ProductGroup,
  type ProductInput,
} from "@/lib/products";
import { PAGE_SIZE, pageRange, readPage } from "@/lib/paging";
import { correctedSpelling } from "@/lib/settings";
import { requireShop } from "@/server/guard";
import { readAll } from "@/server/read-all";
import { TAILORING_SERVICE_PRODUCT, TAILORING_SERVICE_GROUP } from "@/lib/tailoring-workflow";
import { getCatalogue, invalidateCatalogueCache } from "@/server/catalogue-cache";

type Env = { Variables: { userId: string } };

type GroupRow = {
  parent_id: string | null;
  id: string;
  name: string;
  code: string;
  discount_percent: number | string;
};

type ProductRow = {
  id: string;
  group_id: string;
  code: string;
  name: string;
  unit: string;
  price: number | string;
  size_label: string | null;
};

function rankProducts<
  T extends {
    order: (column: string, options?: { ascending?: boolean; referencedTable?: string }) => T;
  },
>(query: T, raw: string | undefined): T {
  const chosen = productSort(raw);
  const ordered =
    chosen.column === "group" || chosen.column === "discount"
      ? query.order(
          chosen.column === "group" ? "product_groups(name)" : "product_groups(discount_percent)",
          {
            ascending: chosen.ascending,
          },
        )
      : query.order(chosen.column, { ascending: chosen.ascending });
  return ordered.order("id", { ascending: true });
}

const groups = new Hono<Env>();
const products = new Hono<Env>();
groups.use("*", requireShop);
products.use("*", requireShop);

groups.get("/", async (c) => {
  const loaded = await loadGroups();
  if ("error" in loaded) return c.json({ error: loaded.error }, 500);
  return c.json({ groups: loaded.groups });
});

groups.get("/stock-summary", async (c) => {
  const { data: summary, error } = await supabaseAdmin.rpc("shop_product_group_stock_summary");
  if (!error && summary) return c.json({ summaries: summary as Record<string, CategoryStock> });

  // Keep the endpoint working on a deployment before the matching migration is applied.
  const [catalogue, stock] = await Promise.all([
    getCatalogue(),
    readAll<{ product_id: string; quantity: number }>((from, to) =>
      supabaseAdmin
        .from("inventory_items")
        .select("product_id,quantity")
        .eq("status", "available")
        .gt("quantity", 0)
        .order("id")
        .range(from, to),
    ),
  ]);
  if (!catalogue || !stock || stock.truncated)
    return c.json({ error: "Could not load category stock totals." }, 500);
  const byProduct = new Map<string, number>();
  for (const item of stock.rows)
    byProduct.set(
      item.product_id,
      (byProduct.get(item.product_id) ?? 0) + Math.round(Number(item.quantity) * 1000),
    );
  const summaries: Record<string, CategoryStock> = Object.fromEntries(
    catalogue.groups.map(({ id }) => [id, { availableProducts: 0, pieces: 0, metres: 0 }]),
  );
  for (const product of catalogue.products) {
    const amount = byProduct.get(product.id) ?? 0;
    const group = summaries[product.groupId];
    if (!group || amount <= 0) continue;
    group.availableProducts += 1;
    if (product.unit === "MT") group.metres += amount;
    else group.pieces += amount;
  }
  for (const { id, parentId } of catalogue.groups) {
    const child = summaries[id];
    const parent = parentId ? summaries[parentId] : undefined;
    if (!child || !parent) continue;
    parent.availableProducts += child.availableProducts;
    parent.pieces += child.pieces;
    parent.metres += child.metres;
  }
  for (const group of Object.values(summaries)) {
    group.pieces /= 1000;
    group.metres /= 1000;
  }
  return c.json({ summaries });
});

const groupDiscountChanges = z
  .array(
    z.object({
      id: z.string().uuid(),
      discount: productGroupSchema.shape.discountPercent.multipleOf(0.01),
      previous: productGroupSchema.shape.discountPercent,
    }),
  )
  .min(1)
  .max(1000);

groups.patch("/discounts", async (c) => {
  const parsed = groupDiscountChanges.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  const { error } = await supabaseAdmin.rpc("save_group_discounts", { changes: parsed.data });
  if (error?.code === "40001") {
    return c.json({ error: "A group changed. Reload the list and review your discounts." }, 409);
  }
  if (error) return c.json({ error: "Could not save group discounts." }, 500);
  invalidateCatalogueCache();
  return c.json({ ok: true });
});

groups.post("/", async (c) => {
  const parsed = productGroupSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  const taken = await groupCodeTaken(parsed.data.code);
  if (taken === "error") return c.json({ error: "Could not check the group code." }, 500);
  if (taken) return c.json({ error: "That group code is already used." }, 400);
  const { data, error } = await supabaseAdmin
    .from("product_groups")
    .insert({
      name: correctedSpelling(parsed.data.name),
      code: parsed.data.code,
      discount_percent: parsed.data.discountPercent,
      ...(parsed.data.parentId !== undefined ? { parent_id: parsed.data.parentId } : {}),
    })
    .select("id, name, code, discount_percent, parent_id")
    .single();
  if (error?.code === "23503" || error?.code === "23514") {
    return c.json({ error: "Choose an existing main category as the parent." }, 400);
  }
  if (error || !data) return c.json({ error: "Could not save the group." }, 500);
  invalidateCatalogueCache();
  return c.json({ group: toGroup(data as GroupRow, 0) }, 201);
});

groups.patch("/:id", async (c) => {
  const parsed = productGroupSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  const id = c.req.param("id");
  if (id === TAILORING_SERVICE_GROUP)
    return c.json({ error: "Tailoring services is a system group." }, 400);
  const taken = await groupCodeTaken(parsed.data.code, id);
  if (taken === "error") return c.json({ error: "Could not check the group code." }, 500);
  if (taken) return c.json({ error: "That group code is already used." }, 400);
  const { data, error } = await supabaseAdmin
    .from("product_groups")
    .update({
      name: correctedSpelling(parsed.data.name),
      code: parsed.data.code,
      discount_percent: parsed.data.discountPercent,
      ...(parsed.data.parentId !== undefined ? { parent_id: parsed.data.parentId } : {}),
    })
    .eq("id", id)
    .select("id, name, code, discount_percent, parent_id")
    .maybeSingle();
  if (error?.code === "23503" || error?.code === "23514") {
    return c.json(
      {
        error:
          "Choose an existing main category. A category with subcategories must stay a main category.",
      },
      400,
    );
  }
  if (error) return c.json({ error: "Could not update the group." }, 500);
  if (!data) return c.json({ error: "Group not found." }, 404);
  invalidateCatalogueCache();
  const catalogue = await getCatalogue();
  if (!catalogue) return c.json({ error: "Could not load catalogue." }, 500);
  const count = catalogue.groups.find((group) => group.id === id)?.productCount ?? 0;
  return c.json({ group: toGroup(data as GroupRow, count) });
});

groups.delete("/:id", async (c) => {
  const id = c.req.param("id");
  const { count, error: countError } = await supabaseAdmin
    .from("products")
    .select("id", { count: "exact", head: true })
    .eq("group_id", id);
  if (countError) return c.json({ error: "Could not check the group." }, 500);
  if ((count ?? 0) > 0)
    return c.json({ error: "Move or remove the products in this group first." }, 400);
  const { error } = await supabaseAdmin.from("product_groups").delete().eq("id", id);
  if (error?.code === "23503") {
    return c.json({ error: "Move or remove the subcategories and products first." }, 400);
  }
  if (error) return c.json({ error: "Could not remove the group." }, 500);
  invalidateCatalogueCache();
  return c.json({ ok: true });
});

products.get("/", async (c) => {
  const q = (c.req.query("q") ?? "").trim().slice(0, 80);
  const groupId = c.req.query("groupId") ?? "";
  const productId = c.req.query("productId");
  if (productId !== undefined && !z.string().uuid().safeParse(productId).success) {
    return c.json({ error: "Invalid product." }, 400);
  }
  const groups = await loadGroups();
  if ("error" in groups) return c.json({ error: groups.error }, 500);
  const byId = new Map(groups.groups.map((group) => [group.id, group]));

  const scope = groupId ? categoryGroupIds(groups.groups, groupId) : null;
  const safe = q.replace(/[%_,]/g, "");
  const picker = c.req.query("picker") === "1";
  const sort = c.req.query("sort");
  const searchInventory = q.length > 0 && q.length <= 40;
  const columns =
    "id, group_id, code, name, unit, price, size_label, product_groups!inner(name, discount_percent)";

  function matchingProducts() {
    let query = supabaseAdmin
      .from("products")
      .select(
        searchInventory ? `${columns},matching_stock:inventory_items()` : columns,
        picker ? undefined : { count: "exact" },
      )
      .neq("id", TAILORING_SERVICE_PRODUCT);
    if (scope) query = query.in("group_id", scope);
    if (productId) query = query.eq("id", productId);

    const filters = safe ? [`name.ilike.%${safe}%`, `code.ilike.%${safe}%`] : [];
    if (searchInventory) {
      query = query.in("matching_stock.inventory_no", [q, q.toUpperCase()]);
      filters.push("matching_stock.not.is.null");
    }
    return filters.length ? query.or(filters.join(",")) : query;
  }

  if (picker) {
    const loaded = await readAll<ProductRow>((from, to) => {
      const source = matchingProducts();
      const ranked = sort
        ? rankProducts(source, sort)
        : source.order("created_at", { ascending: false }).order("id", { ascending: false });
      return ranked.range(from, to).overrideTypes<ProductRow[], { merge: false }>();
    });
    if (!loaded) return c.json({ error: "Could not load products." }, 500);
    const rows = loaded.rows.flatMap((row) => {
      const group = byId.get(row.group_id);
      return group ? [toProduct(row, group)] : [];
    });
    return c.json({ products: rows, total: rows.length, page: 1, pageSize: rows.length });
  }

  const page = readPage(c.req.query("page"));
  const { from, to } = pageRange(page);
  const { data, error, count } = await rankProducts(matchingProducts(), sort)
    .range(from, to)
    .overrideTypes<ProductRow[], { merge: false }>();
  if (error) return c.json({ error: "Could not load products." }, 500);

  const rows = (data ?? []).flatMap((row) => {
    const group = byId.get(row.group_id);
    if (!group) return [];
    return [toProduct(row, group)];
  });
  if (c.req.query("availability") === "1" && rows.length > 0) {
    const productIds = rows.map(({ id }) => id);
    const stock = await readAll<{ product_id: string; quantity: number }>((from, to) =>
      supabaseAdmin
        .from("inventory_items")
        .select("product_id,quantity")
        .in("product_id", productIds)
        .eq("status", "available")
        .gt("quantity", 0)
        .order("id")
        .range(from, to),
    );
    if (!stock || stock.truncated)
      return c.json({ error: "Could not load product availability." }, 500);
    const quantities = new Map<string, number>();
    for (const item of stock.rows) {
      quantities.set(
        item.product_id,
        (quantities.get(item.product_id) ?? 0) + Number(item.quantity),
      );
    }
    return c.json({
      products: rows.map((product) => ({
        ...product,
        availableQuantity: quantities.get(product.id) ?? 0,
      })),
      total: count ?? rows.length,
      page,
      pageSize: PAGE_SIZE,
    });
  }
  return c.json({ products: rows, total: count ?? rows.length, page, pageSize: PAGE_SIZE });
});

products.post("/", async (c) => {
  const parsed = productSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  const group = await findGroup(parsed.data.groupId);
  if (!group) return c.json({ error: "Choose a product group." }, 400);

  const code = parsed.data.code || (await generatedCode(group));
  if (!code) return c.json({ error: "Could not create a product code." }, 500);
  const saved = await insertProduct({ ...parsed.data, code }, group);
  if ("error" in saved) return c.json({ error: saved.error }, saved.status);
  invalidateCatalogueCache();
  return c.json({ product: saved.product }, 201);
});

products.patch("/:id", async (c) => {
  if (c.req.param("id") === TAILORING_SERVICE_PRODUCT)
    return c.json({ error: "Stitching service is a system product." }, 400);
  const parsed = productSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);
  if (!parsed.data.code) return c.json({ error: "Enter a product code." }, 400);
  const id = c.req.param("id");
  const group = await findGroup(parsed.data.groupId);
  if (!group) return c.json({ error: "Choose a product group." }, 400);

  const { data, error } = await supabaseAdmin
    .from("products")
    .update({
      group_id: parsed.data.groupId,
      code: parsed.data.code,
      name: parsed.data.name,
      unit: parsed.data.unit,
      price: parsed.data.price,
      ...(parsed.data.size === undefined ? {} : { size_label: parsed.data.size || null }),
    })
    .eq("id", id)
    .select("id, group_id, code, name, unit, price, size_label")
    .maybeSingle();
  if (isDuplicate(error)) return c.json({ error: "That product code is already used." }, 400);
  if (error?.code === "PT409") return c.json({ error: error.message }, 409);
  if (error) return c.json({ error: "Could not update the product." }, 500);
  if (!data) return c.json({ error: "Product not found." }, 404);
  invalidateCatalogueCache();
  return c.json({ product: toProduct(data as ProductRow, group) });
});

products.delete("/:id", async (c) => {
  if (c.req.param("id") === TAILORING_SERVICE_PRODUCT)
    return c.json({ error: "Stitching service is a system product." }, 400);
  const { error } = await supabaseAdmin.from("products").delete().eq("id", c.req.param("id"));
  if (error) return c.json({ error: "Could not remove the product." }, 500);
  invalidateCatalogueCache();
  return c.json({ ok: true });
});

export { groups as productGroupRoutes, products as productRoutes };

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

async function loadGroups(): Promise<{ groups: ProductGroup[] } | { error: string }> {
  const catalogue = await getCatalogue();
  if (!catalogue) return { error: "Could not load groups." };
  return { groups: catalogue.groups };
}

async function groupCodeTaken(code: string, exceptId?: string): Promise<boolean | "error"> {
  const { data, error } = await supabaseAdmin.from("product_groups").select("id").eq("code", code);
  if (error) return "error";
  return (data ?? []).some((row) => row.id !== exceptId);
}

async function findGroup(id: string): Promise<ProductGroup | null> {
  const { data, error } = await supabaseAdmin
    .from("product_groups")
    .select("id, name, code, discount_percent, parent_id")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  return toGroup(data as GroupRow, 0);
}

async function generatedCode(group: ProductGroup): Promise<string | null> {
  const loaded = await readAll<{ code: string }>((from, to) =>
    supabaseAdmin.from("products").select("code").order("id").range(from, to),
  );
  if (!loaded) return null;
  return nextProductCode(
    group.code,
    loaded.rows.map((row) => row.code),
  );
}

async function insertProduct(
  input: ProductInput,
  group: ProductGroup,
): Promise<{ product: Product } | { error: string; status: 400 | 500 }> {
  const { data, error } = await supabaseAdmin
    .from("products")
    .insert({
      group_id: input.groupId,
      code: input.code,
      name: input.name,
      unit: input.unit,
      price: input.price,
      size_label: input.size || null,
    })
    .select("id, group_id, code, name, unit, price, size_label")
    .single();
  if (isDuplicate(error)) return { error: "That product code is already used.", status: 400 };
  if (error || !data) return { error: "Could not save the product.", status: 500 };
  return { product: toProduct(data as ProductRow, group) };
}

function isDuplicate(error: { code?: string } | null): boolean {
  return error?.code === "23505";
}

function money(value: number | string): number {
  return Number(value);
}

function toGroup(row: GroupRow, productCount: number): ProductGroup {
  return {
    id: row.id,
    name: row.name,
    code: row.code,
    discountPercent: money(row.discount_percent),
    productCount,
    parentId: row.parent_id,
  };
}

function toProduct(row: ProductRow, group: ProductGroup): Product {
  return {
    id: row.id,
    groupId: row.group_id,
    groupName: group.name,
    groupCode: group.code,
    discountPercent: group.discountPercent,
    code: row.code,
    name: row.name,
    unit: row.unit === "MT" ? "MT" : "NO",
    price: money(row.price),
    size: row.size_label ?? null,
  };
}
