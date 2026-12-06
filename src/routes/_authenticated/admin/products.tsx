import { useDeferredValue, useState, type ReactNode } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Pencil, Plus, Tags, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import {
  UNITS,
  formatRupees,
  PRODUCT_SORTS,
  unitLabel,
  type Product,
  type ProductSort,
  type CategoryStock,
  type ProductGroup,
  type Unit,
} from "@/lib/products";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { DownloadPdfButton } from "@/components/app/DownloadPdfButton";
import { PrintTableButton } from "@/components/app/PrintTableButton";
import { ListFooter } from "@/components/app/ListFooter";
import { DeskTable, PhoneCard, PhoneCards } from "@/components/app/PhoneList";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export const Route = createFileRoute("/_authenticated/admin/products")({
  head: () => ({
    meta: [
      { title: "Products — Ladies Collections" },
      {
        name: "description",
        content: "Product groups, prices and discounts for Ladies Collections.",
      },
    ],
  }),
  component: ProductsPage,
});

export function ProductsPage({ categories = false }: { categories?: boolean } = {}) {
  const [tab, setTab] = useState(categories ? "groups" : "products");
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [q, setQ] = useState("");
  const deferred = useDeferredValue(q);
  const [groupId, setGroupId] = useState("");
  const [sort, setSort] = useState<ProductSort>("name-asc");
  const [page, setPage] = useState(1);
  const groups = useQuery({
    queryKey: ["product-groups"],
    queryFn: () => apiFetch<{ groups: ProductGroup[] }>("/api/product-groups"),
  });
  const products = useQuery({
    queryKey: ["products", deferred, groupId, sort, page],
    enabled: tab === "products",
    queryFn: () => {
      const params = new URLSearchParams();
      if (deferred.trim()) params.set("q", deferred.trim());
      if (groupId) params.set("groupId", groupId);
      if (sort !== "name-asc") params.set("sort", sort);
      params.set("page", String(page));
      return apiFetch<{ products: Product[]; total: number }>(`/api/products?${params.toString()}`);
    },
  });

  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-5 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-semibold">{categories ? "Categories" : "Products"}</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            {categories
              ? "Organize products into categories and subcategories, and check stock availability."
              : "Manage products, codes, and prices."}
          </p>
        </div>

        {categories ? (
          <Button
            type="button"
            onClick={() => {
              setTab("groups");
              setCategoryOpen(true);
            }}
          >
            <Plus aria-hidden /> Add category
          </Button>
        ) : null}
      </header>
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="h-auto w-full justify-start overflow-x-auto">
          <TabsTrigger value="products">Products</TabsTrigger>
          <TabsTrigger value="groups">Categories</TabsTrigger>
          <TabsTrigger value="discounts">Group discounts</TabsTrigger>
        </TabsList>
        <TabsContent value="products" className="space-y-4">
          <ProductPanel
            groups={groups.data?.groups ?? []}
            products={products.data?.products ?? []}
            total={products.data?.total ?? 0}
            page={page}
            loading={products.isLoading}
            error={products.error instanceof Error ? products.error.message : null}
            q={q}
            groupId={groupId}
            sort={sort}
            onQ={(value) => {
              setQ(value);
              setPage(1);
            }}
            onGroup={(value) => {
              setGroupId(value);
              setPage(1);
            }}
            onSort={(value) => {
              setSort(value);
              setPage(1);
            }}
            onPage={setPage}
          />
        </TabsContent>
        <TabsContent value="groups">
          <GroupPanel
            groups={groups.data?.groups ?? []}
            loading={groups.isLoading}
            error={groups.error instanceof Error ? groups.error.message : null}
            addCategory={categoryOpen}
            onCloseAdd={() => setCategoryOpen(false)}
            hideAddButton={categories}
            onProducts={(id) => {
              setGroupId(id);
              setPage(1);
              setTab("products");
            }}
          />
        </TabsContent>
        <TabsContent value="discounts">
          {groups.isLoading ? (
            <p>Loading groups…</p>
          ) : groups.error ? (
            <p role="alert">{groups.error.message}</p>
          ) : (
            <GroupDiscounts groups={groups.data?.groups ?? []} />
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}

function ProductPanel({
  groups,
  products,
  total,
  page,
  loading,
  error,
  q,
  groupId,
  sort,
  onQ,
  onGroup,
  onSort,
  onPage,
}: {
  groups: ProductGroup[];
  products: Product[];
  total: number;
  page: number;
  loading: boolean;
  error: string | null;
  q: string;
  groupId: string;
  sort: ProductSort;
  onQ: (value: string) => void;
  onGroup: (value: string) => void;
  onSort: (value: ProductSort) => void;
  onPage: (page: number) => void;
}) {
  const queryClient = useQueryClient();
  const [editor, setEditor] = useState<Product | "new" | null>(null);

  return (
    <>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row sm:flex-wrap">
          <Input
            value={q}
            onChange={(event) => onQ(event.target.value)}
            placeholder="Name, product code or inventory no."
            aria-label="Search products by name, product code or inventory number"
            className="w-full sm:w-72"
          />
          <Select
            value={groupId || "all"}
            onValueChange={(value) => onGroup(value === "all" ? "" : value)}
          >
            <SelectTrigger className="w-full sm:w-48">
              <SelectValue placeholder="All groups" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All groups</SelectItem>
              {groups.map((group) => (
                <SelectItem key={group.id} value={group.id}>
                  {group.parentId
                    ? `${groups.find(({ id }) => id === group.parentId)?.name ?? ""} / `
                    : ""}
                  {group.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={sort} onValueChange={(value) => onSort(value as ProductSort)}>
            <SelectTrigger className="w-full sm:w-48" aria-label="Sort">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PRODUCT_SORTS.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-wrap gap-2">
          <ExportExcelButton
            filename="products"
            load={async () => {
              const params = new URLSearchParams({ picker: "1" });
              if (q.trim()) params.set("q", q.trim());
              if (groupId) params.set("groupId", groupId);
              if (sort !== "name-asc") params.set("sort", sort);
              const data = await apiFetch<{ products: Product[] }>(
                `/api/products?${params.toString()}`,
              );
              return [
                {
                  name: "Products",
                  columns: ["Code", "Group", "Name", "Measurement", "Price", "Group discount %"],
                  rows: data.products.map((product) => [
                    product.code,
                    product.groupName,
                    product.name,
                    product.unit,
                    product.price,
                    product.discountPercent || "",
                  ]),
                },
              ];
            }}
          />
          <DownloadPdfButton
            filename="products.pdf"
            title="PRODUCTS LIST"
            load={() => productPrintRows(q, groupId, sort)}
          />
          <PrintTableButton title="PRODUCTS LIST" load={() => productPrintRows(q, groupId, sort)} />
          <Button
            className="rounded-full"
            onClick={() => setEditor("new")}
            disabled={groups.length === 0}
          >
            Add product
          </Button>
        </div>
      </div>
      {groups.length === 0 && !loading ? (
        <p className="text-sm text-muted-foreground">
          Add a product group first. Sarees, blouse, fabrics and the rest live there.
        </p>
      ) : null}
      {loading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {!loading && !error && products.length === 0 ? (
        <p className="text-sm text-muted-foreground">No products yet.</p>
      ) : null}
      {products.length > 0 ? (
        <>
          <PhoneCards>
            {products.map((product) => (
              <PhoneCard
                key={product.id}
                title={product.name || product.code}
                detail={`${product.code} · ${product.groupName} · ${unitLabel(product.unit)} · ${formatRupees(product.price)}${product.discountPercent ? ` · ${product.discountPercent}%` : ""}`}
              >
                <Button asChild variant="outline" size="sm" className="rounded-full">
                  <Link to="/admin/inventory" search={{ receive: product.id }}>
                    Add stock
                  </Link>
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  onClick={() => setEditor(product)}
                >
                  Edit
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  onClick={() => {
                    if (
                      !window.confirm(
                        `Remove ${product.name || "this product"}? This cannot be undone.`,
                      )
                    )
                      return;
                    void apiFetch(`/api/products/${product.id}`, { method: "DELETE" })
                      .then(() => queryClient.invalidateQueries({ queryKey: ["products"] }))
                      .then(() => queryClient.invalidateQueries({ queryKey: ["product-groups"] }))
                      .catch((reason: Error) => toast.error(reason.message));
                  }}
                >
                  Remove
                </Button>
              </PhoneCard>
            ))}
          </PhoneCards>
          <DeskTable>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Name</TableHead>
                  <TableHead>Group</TableHead>
                  <TableHead>Measurement</TableHead>
                  <TableHead>Price</TableHead>
                  <TableHead>Discount</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {products.map((product) => (
                  <TableRow key={product.id}>
                    <TableCell className="whitespace-nowrap font-mono text-sm">
                      {product.code}
                    </TableCell>
                    <TableCell>{product.name}</TableCell>
                    <TableCell>{product.groupName}</TableCell>
                    <TableCell>{unitLabel(product.unit)}</TableCell>
                    <TableCell>{formatRupees(product.price)}</TableCell>
                    <TableCell>
                      {product.discountPercent ? `${product.discountPercent}%` : ""}
                    </TableCell>
                    <TableCell className="space-x-2 text-right">
                      <Button asChild variant="outline" size="sm" className="rounded-full">
                        <Link to="/admin/inventory" search={{ receive: product.id }}>
                          Add stock
                        </Link>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="rounded-full"
                        onClick={() => setEditor(product)}
                      >
                        Edit
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        className="rounded-full"
                        onClick={() => {
                          if (
                            !window.confirm(
                              `Remove ${product.name || "this product"}? This cannot be undone.`,
                            )
                          )
                            return;
                          void apiFetch(`/api/products/${product.id}`, { method: "DELETE" })
                            .then(() => queryClient.invalidateQueries({ queryKey: ["products"] }))
                            .then(() =>
                              queryClient.invalidateQueries({ queryKey: ["product-groups"] }),
                            )
                            .catch((reason: Error) => toast.error(reason.message));
                        }}
                      >
                        Remove
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </DeskTable>
        </>
      ) : null}
      <ListFooter page={page} total={total} shown={products.length} onPage={onPage} />
      <ProductDialog
        open={editor !== null}
        product={editor === "new" ? null : editor}
        groups={groups}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
        onSaved={() => {
          setEditor(null);
          void queryClient.invalidateQueries({ queryKey: ["products"] });
          void queryClient.invalidateQueries({ queryKey: ["product-groups"] });
        }}
      />
    </>
  );
}

function GroupDiscounts({ groups }: { groups: ProductGroup[] }) {
  const queryClient = useQueryClient();
  const [drafts, setDrafts] = useState<Record<string, { value: string; previous: number }>>({});
  const save = useMutation({
    mutationFn: () =>
      apiFetch("/api/product-groups/discounts", {
        method: "PATCH",
        body: JSON.stringify(
          Object.entries(drafts).map(([id, draft]) => ({
            id,
            discount: Number(draft.value),
            previous: draft.previous,
          })),
        ),
      }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["product-groups"] }),
        queryClient.invalidateQueries({ queryKey: ["products"] }),
      ]);
      setDrafts({});
      toast.success("Group discounts saved.");
    },
    onError: (error: Error) => toast.error(error.message),
  });
  if (!groups.length) return <p>No product groups yet.</p>;
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (!save.isPending && Object.keys(drafts).length) save.mutate();
      }}
    >
      <fieldset disabled={save.isPending} className="space-y-3">
        <legend className="text-lg font-semibold">Group-wise discounts</legend>
        {groups.map((group) => (
          <div key={group.id} className="flex items-center justify-between gap-4 border-b pb-2">
            <Label htmlFor={`discount-${group.id}`}>{group.name} (%)</Label>
            <Input
              id={`discount-${group.id}`}
              type="number"
              min={0}
              max={100}
              step="0.01"
              className="w-28"
              value={drafts[group.id]?.value ?? (group.discountPercent || "")}
              onChange={(event) => {
                const value = event.target.value;
                setDrafts((current) => {
                  const previous = current[group.id]?.previous ?? group.discountPercent;
                  const next = { ...current };
                  if (Number(value) === previous) delete next[group.id];
                  else next[group.id] = { value, previous };
                  return next;
                });
              }}
            />
          </div>
        ))}
      </fieldset>
      <Button type="submit" disabled={save.isPending || !Object.keys(drafts).length}>
        {save.isPending ? "Saving…" : "Save discounts"}
      </Button>
    </form>
  );
}

function GroupPanel({
  groups,
  loading,
  error,
  addCategory,
  onCloseAdd,
  hideAddButton,
  onProducts,
}: {
  groups: ProductGroup[];
  loading: boolean;
  error: string | null;
  addCategory: boolean;
  onCloseAdd: () => void;
  hideAddButton: boolean;
  onProducts: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [search, setSearch] = useState("");
  const groupsById = new Map(groups.map((group) => [group.id, group]));
  const parentName = (group: ProductGroup) =>
    group.parentId ? (groupsById.get(group.parentId)?.name ?? "") : "";
  const categoryType = (group: ProductGroup) => (group.parentId ? "Subcategory" : "Main category");
  const childrenByParent = new Map<string, ProductGroup[]>();
  for (const group of groups) {
    if (!group.parentId) continue;
    const children = childrenByParent.get(group.parentId) ?? [];
    children.push(group);
    childrenByParent.set(group.parentId, children);
  }
  const visible = groups
    .filter((group) => !group.parentId)
    .flatMap((group) => [group, ...(childrenByParent.get(group.id) ?? [])])
    .filter((group) =>
      `${group.name} ${group.code} ${parentName(group)}`
        .toLowerCase()
        .includes(search.trim().toLowerCase()),
    );
  const [editor, setEditor] = useState<ProductGroup | "new" | null>(null);
  const stock = useQuery({
    queryKey: ["inventory", "category-stock"],
    queryFn: () =>
      apiFetch<{ summaries: Record<string, CategoryStock> }>("/api/product-groups/stock-summary"),
  });
  function remove(group: ProductGroup) {
    if (!window.confirm(`Remove ${group.name}? This cannot be undone.`)) return;
    void apiFetch(`/api/product-groups/${group.id}`, { method: "DELETE" })
      .then(() =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: ["product-groups"] }),
          queryClient.invalidateQueries({ queryKey: ["inventory"] }),
          queryClient.invalidateQueries({ queryKey: ["products"] }),
        ]),
      )
      .catch((reason: Error) => toast.error(reason.message));
  }
  return (
    <section className="min-w-0 space-y-3 rounded-xl border bg-card" aria-label="Category list">
      <div className="flex flex-wrap items-center justify-between gap-3 p-4">
        <h2 className="w-full font-semibold">Category list</h2>
        <Input
          aria-label="Search categories"
          placeholder="Search categories"
          className="max-w-xs"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <div className="flex flex-wrap gap-2">
          <ExportExcelButton
            filename="product-groups"
            load={async () => [
              {
                name: "Groups",
                columns: [
                  "Category",
                  "Type",
                  "Parent",
                  "Code",
                  "Discount %",
                  "Products",
                  "Available products",
                  "Pieces",
                  "Metres",
                ],
                rows: visible.map((group) => {
                  const summary = stock.data?.summaries[group.id];
                  return [
                    group.name,
                    categoryType(group),
                    parentName(group),
                    group.code,
                    group.discountPercent || "",
                    group.productCount,
                    summary?.availableProducts ?? "",
                    summary?.pieces ?? "",
                    summary?.metres ?? "",
                  ];
                }),
              },
            ]}
          />
          {!hideAddButton ? (
            <Button type="button" onClick={() => setEditor("new")}>
              <Plus aria-hidden /> Add category
            </Button>
          ) : null}
          {!loading && !error ? (
            <p className="self-center text-sm text-muted-foreground">{visible.length} records</p>
          ) : null}
        </div>
      </div>
      {stock.isError ? (
        <p role="status" className="px-4 text-sm text-muted-foreground">
          Stock totals are temporarily unavailable.
        </p>
      ) : null}
      {loading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      {!loading && visible.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {search.trim() ? "No categories match." : "No categories yet."}
        </p>
      ) : null}
      {visible.length > 0 ? (
        <>
          <PhoneCards>
            {visible.map((group) => (
              <PhoneCard
                key={group.id}
                title={group.name}
                detail={`${parentName(group) ? `${parentName(group)} · ` : ""}${group.code}${group.discountPercent ? ` · ${group.discountPercent}%` : ""} · ${group.productCount} products`}
              >
                {stock.data?.summaries[group.id] ? (
                  <p className="w-full text-xs text-muted-foreground">
                    {stock.data.summaries[group.id]?.availableProducts} available ·{" "}
                    {stock.data.summaries[group.id]?.pieces} pcs ·{" "}
                    {stock.data.summaries[group.id]?.metres} m
                  </p>
                ) : null}
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => onProducts(group.id)}
                >
                  Products
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  onClick={() => setEditor(group)}
                >
                  Edit
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  onClick={() => remove(group)}
                >
                  Remove
                </Button>
              </PhoneCard>
            ))}
          </PhoneCards>
          <DeskTable>
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40">
                  <TableHead>Category</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Parent</TableHead>
                  <TableHead>Code</TableHead>
                  <TableHead>Discount</TableHead>
                  <TableHead>Products</TableHead>
                  <TableHead>Available products</TableHead>
                  <TableHead>Units in stock</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {visible.map((group) => {
                  const summary =
                    stock.data?.summaries[group.id] ??
                    (stock.isSuccess ? { availableProducts: 0, pieces: 0, metres: 0 } : null);
                  return (
                    <TableRow key={group.id}>
                      <TableCell className="font-medium">
                        <span
                          className={
                            group.parentId
                              ? "flex items-center gap-2 pl-4"
                              : "flex items-center gap-2"
                          }
                        >
                          <Tags className="size-4 text-primary" aria-hidden /> {group.name}
                        </span>
                      </TableCell>
                      <TableCell>{categoryType(group)}</TableCell>
                      <TableCell>{parentName(group) || "—"}</TableCell>
                      <TableCell>{group.code}</TableCell>
                      <TableCell>
                        {group.discountPercent ? `${group.discountPercent}%` : ""}
                      </TableCell>
                      <TableCell>
                        <Button
                          variant="link"
                          size="sm"
                          className="h-auto p-0"
                          aria-label={`View products in ${group.name}`}
                          onClick={() => onProducts(group.id)}
                        >
                          {group.productCount}
                        </Button>
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        {summary ? (
                          <span className="rounded-full bg-emerald-500/10 px-2 py-1 text-xs">
                            {summary.availableProducts} of {group.productCount}
                          </span>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">
                        {summary
                          ? [
                              summary.pieces ? `${summary.pieces.toLocaleString("en-IN")} pcs` : "",
                              summary.metres ? `${summary.metres.toLocaleString("en-IN")} m` : "",
                            ]
                              .filter(Boolean)
                              .join(" · ") || "0"
                          : "—"}
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Edit category ${group.name}`}
                            onClick={() => setEditor(group)}
                          >
                            <Pencil aria-hidden />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`Remove category ${group.name}`}
                            onClick={() => remove(group)}
                          >
                            <Trash2 aria-hidden />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </DeskTable>
        </>
      ) : null}
      <GroupDialog
        open={addCategory || editor !== null}
        group={editor === "new" ? null : editor}
        groups={groups}
        onOpenChange={(open) => {
          if (!open) {
            setEditor(null);
            onCloseAdd();
          }
        }}
        onSaved={() => {
          setEditor(null);
          onCloseAdd();
          void queryClient.invalidateQueries({ queryKey: ["inventory"] });
          void queryClient.invalidateQueries({ queryKey: ["products"] });
          void queryClient.invalidateQueries({ queryKey: ["product-groups"] });
        }}
      />
    </section>
  );
}

function ProductDialog({
  open,
  product,
  groups,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  product: Product | null;
  groups: ProductGroup[];
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [groupId, setGroupId] = useState(product?.groupId ?? groups[0]?.id ?? "");
  const [name, setName] = useState(product?.name ?? "");
  const [code, setCode] = useState(product?.code ?? "");
  const [unit, setUnit] = useState<Unit>(product?.unit ?? "NO");
  const [price, setPrice] = useState(product ? String(product.price) : "");
  const [seen, setSeen] = useState<string | null>(null);
  const mode = open ? (product?.id ?? "new") : null;
  if (mode && seen !== mode) {
    setSeen(mode);
    setGroupId(product?.groupId ?? groups[0]?.id ?? "");
    setName(product?.name ?? "");
    setCode(product?.code ?? "");
    setUnit(product?.unit ?? "NO");
    setPrice(product ? String(product.price) : "");
  }

  const save = useMutation({
    mutationFn: async () => {
      const amount = Number(price);
      if (!groupId) throw new Error("Choose a product group.");
      if (!Number.isFinite(amount)) throw new Error("Enter a price.");
      const body = { groupId, name, code, unit, price: amount };
      if (product) {
        await apiFetch(`/api/products/${product.id}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        return;
      }
      await apiFetch("/api/products", { method: "POST", body: JSON.stringify(body) });
    },
    onSuccess: () => {
      toast.success(product ? "Product updated." : "Product added.");
      onSaved();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{product ? "Edit product" : "Add product"}</DialogTitle>
          <DialogDescription>
            {product
              ? "Update the price, unit or group."
              : "Leave the code blank and the next code for that group is used."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <Field label="Group" id="product-group">
            <Select {...(groupId ? { value: groupId } : {})} onValueChange={setGroupId}>
              <SelectTrigger id="product-group">
                <SelectValue placeholder="Choose" />
              </SelectTrigger>
              <SelectContent>
                {groups.map((group) => (
                  <SelectItem key={group.id} value={group.id}>
                    {group.parentId
                      ? `${groups.find(({ id }) => id === group.parentId)?.name ?? ""} / `
                      : ""}
                    {group.name} ({group.code})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Name" id="product-name">
            <Input
              id="product-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={120}
            />
          </Field>
          <Field label="Code" id="product-code">
            <Input
              id="product-code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              maxLength={40}
            />
          </Field>
          <Field label="Measurement" id="product-unit">
            <Select value={unit} onValueChange={(value) => setUnit(value as Unit)}>
              <SelectTrigger id="product-unit">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {UNITS.map((item) => (
                  <SelectItem key={item} value={item}>
                    {unitLabel(item)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Price" id="product-price">
            <Input
              id="product-price"
              inputMode="decimal"
              value={price}
              onChange={(event) => setPrice(event.target.value)}
              required
            />
          </Field>
          <DialogFooter>
            <Button type="submit" className="rounded-full" disabled={save.isPending}>
              {save.isPending ? "Saving…" : product ? "Save" : "Add product"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GroupDialog({
  open,
  group,
  groups,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  group: ProductGroup | null;
  groups: ProductGroup[];
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [parentId, setParentId] = useState(group?.parentId ?? "");
  const [name, setName] = useState(group?.name ?? "");
  const [code, setCode] = useState(group?.code ?? "");
  const [discount, setDiscount] = useState(
    group?.discountPercent ? String(group.discountPercent) : "",
  );
  const [seen, setSeen] = useState<string | null>(null);
  const mode = open ? (group?.id ?? "new") : null;
  if (seen !== mode) {
    setSeen(mode);
    if (mode) {
      setParentId(group?.parentId ?? "");
      setName(group?.name ?? "");
      setCode(group?.code ?? "");
      setDiscount(group?.discountPercent ? String(group.discountPercent) : "");
    }
  }
  const hasChildren = !!group && groups.some((category) => category.parentId === group.id);
  const parents = groups.filter((category) => !category.parentId && category.id !== group?.id);

  const save = useMutation({
    mutationFn: async () => {
      const discountPercent = Number(discount);
      if (!Number.isFinite(discountPercent)) throw new Error("Enter a discount.");
      const body = { name, code, discountPercent, parentId: parentId || null };
      if (group) {
        await apiFetch(`/api/product-groups/${group.id}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        return;
      }
      await apiFetch("/api/product-groups", { method: "POST", body: JSON.stringify(body) });
    },
    onSuccess: () => {
      toast.success(group ? "Category updated." : "Category added.");
      onSaved();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{group ? "Edit category" : "Add category"}</DialogTitle>
          <DialogDescription>
            The code prefixes new product codes. The discount applies to products assigned to this
            category.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <Field label="Name" id="group-name">
            <Input
              id="group-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={80}
            />
          </Field>
          <Field label="Parent category" id="group-parent">
            <Select
              value={parentId || "main"}
              onValueChange={(value) => setParentId(value === "main" ? "" : value)}
              disabled={hasChildren}
            >
              <SelectTrigger id="group-parent">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="main">None (main category)</SelectItem>
                {parents.map((parent) => (
                  <SelectItem key={parent.id} value={parent.id}>
                    {parent.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {hasChildren ? (
              <p className="mt-1 text-xs text-muted-foreground">
                Categories with subcategories stay at the main level.
              </p>
            ) : null}
          </Field>
          <Field label="Code" id="group-code">
            <Input
              id="group-code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              required
              maxLength={12}
            />
          </Field>
          <Field label="Discount %" id="group-discount">
            <Input
              id="group-discount"
              inputMode="decimal"
              value={discount}
              onChange={(event) => setDiscount(event.target.value)}
            />
          </Field>
          <DialogFooter>
            <Button type="submit" className="rounded-full" disabled={save.isPending}>
              {save.isPending ? "Saving…" : group ? "Save" : "Add category"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

async function productPrintRows(q: string, groupId: string, sort: ProductSort) {
  const params = new URLSearchParams({ picker: "1" });
  if (q.trim()) params.set("q", q.trim());
  if (groupId) params.set("groupId", groupId);
  if (sort !== "name-asc") params.set("sort", sort);
  const data = await apiFetch<{ products: Product[] }>(`/api/products?${params.toString()}`);
  return {
    columns: ["SL.NO.", "PRODUCT CODE", "PRODUCT GROUP", "PRODUCT NAME", "UNIT", "PRICE"],
    rows: data.products.map((product, index) => [
      index + 1,
      product.code,
      product.groupName,
      product.name,
      product.unit,
      product.price,
    ]),
  };
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
