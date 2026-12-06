import { useDeferredValue, useEffect, useRef, useState, type ReactNode } from "react";
import { Barcode, Ellipsis, Pencil, Plus } from "lucide-react";
import { flushSync } from "react-dom";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import {
  formatPurchaseNumbers,
  INVENTORY_SORTS,
  type InventoryItem,
  type InventorySort,
  type ProductStock,
  type PurchaseLine,
} from "@/lib/inventory";
import { formatRupees, unitLabel, type Product, type ProductGroup } from "@/lib/products";
import { monthStart } from "@/lib/reports";
import { lineAmount, shopToday } from "@/lib/sales";
import { LabelSheet, type BarcodeLabel } from "@/components/app/BarcodeLabel";
import { barcodeLabelsDocument } from "@/lib/barcode-labels";
import { printHtmlInSameTab } from "@/components/app/ShopSlip";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { InventoryCategoryFilters } from "@/components/app/InventoryCategoryFilters";
import { InventoryProducts } from "@/components/app/InventoryProducts";
import { ListFooter } from "@/components/app/ListFooter";
import { PAGE_SIZE } from "@/lib/paging";
import { DeskTable, PhoneCard, PhoneCards } from "@/components/app/PhoneList";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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

export const Route = createFileRoute("/_authenticated/admin/inventory")({
  head: () => ({
    meta: [
      { title: "Inventory — Ladies Collections" },
      { name: "description", content: "Stock rows and barcode labels for Ladies Collections." },
    ],
  }),
  validateSearch: z.object({
    q: z.string().max(80).optional().catch(undefined),
    receive: z.string().uuid().optional().catch(undefined),
  }),
  component: InventoryPage,
});

function printBarcodeSheet(labels: BarcodeLabel[]) {
  if (labels.length === 0) return;
  printHtmlInSameTab(barcodeLabelsDocument(labels));
}

function InventoryPage() {
  const { q, receive } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [tab, setTab] = useState(q || receive ? "stock" : "products");
  const [addStock, setAddStock] = useState(false);
  const [productScope, setProductScope] = useState<ProductStock | null>(null);
  const activeTab = receive ? "stock" : tab;
  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-semibold">Inventory</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Manage product availability, stock numbers, purchase receipts, and barcode labels.
          </p>
        </div>
        <nav aria-label="Inventory shortcuts" className="flex flex-wrap gap-2">
          <Button asChild variant="outline">
            <Link to="/admin/stock-verification">Stock verification</Link>
          </Button>
          <Button asChild variant="outline">
            <Link to="/admin/products">Manage products</Link>
          </Button>
          <Button
            onClick={() => {
              setTab("stock");
              setAddStock(true);
            }}
          >
            <Plus aria-hidden /> Add stock
          </Button>
        </nav>
      </div>
      <Tabs value={activeTab} onValueChange={setTab}>
        <TabsList className="h-auto w-full justify-start overflow-x-auto">
          <TabsTrigger value="products">Stock by product</TabsTrigger>
          <TabsTrigger value="stock">Stock numbers</TabsTrigger>
          <TabsTrigger value="current">Current stock</TabsTrigger>
          <TabsTrigger value="purchases">Purchases</TabsTrigger>
          <TabsTrigger value="barcodes">Barcodes</TabsTrigger>
        </TabsList>
        <TabsContent value="products">
          <InventoryProducts
            onViewStock={(product) => {
              setProductScope(product);
              setTab("stock");
            }}
            onAddStock={(product) => {
              setProductScope(product);
              setTab("stock");
              setAddStock(true);
            }}
          />
        </TabsContent>
        <TabsContent value="stock">
          <StockPanel
            key={productScope?.id ?? "all"}
            productScope={productScope}
            onClearProduct={() => setProductScope(null)}
            addStock={addStock || Boolean(receive)}
            receivingProductId={receive ?? productScope?.id}
            onCloseAdd={() => {
              setAddStock(false);
              if (receive) {
                setTab("stock");
                void navigate({
                  search: (previous) => ({ ...previous, receive: undefined }),
                  replace: true,
                });
              }
            }}
          />
        </TabsContent>
        <TabsContent value="current">
          <CurrentStockPanel />
        </TabsContent>
        <TabsContent value="purchases">
          <PurchasesPanel />
        </TabsContent>
        <TabsContent value="barcodes">
          <BarcodePanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function StockPanel({
  productScope,
  onClearProduct,
  addStock,
  receivingProductId,
  onCloseAdd,
}: {
  productScope: ProductStock | null;
  onClearProduct: () => void;
  addStock: boolean;
  receivingProductId: string | undefined;
  onCloseAdd: () => void;
}) {
  const queryClient = useQueryClient();
  const { q: initialSearch } = Route.useSearch();
  const [q, setQ] = useState(initialSearch ?? "");
  const deferred = useDeferredValue(q);
  const [categoryId, setCategoryId] = useState("");
  const [subcategoryId, setSubcategoryId] = useState("");
  const groupId = subcategoryId || categoryId;
  const [filteredProductId, setProductId] = useState("");
  const productId = productScope?.id ?? filteredProductId;
  const [sort, setSort] = useState<InventorySort>("latest");
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("all");
  const [editor, setEditor] = useState<InventoryItem | "new" | null>(null);
  const [stickers, setStickers] = useState<BarcodeLabel[]>([]);
  const previewRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (stickers.length === 0) return;
    const frame = requestAnimationFrame(() =>
      previewRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }),
    );
    return () => cancelAnimationFrame(frame);
  }, [stickers]);
  const labelPreview = useMutation({
    mutationFn: (item: InventoryItem) =>
      apiFetch<{ labels: BarcodeLabel[] }>(
        `/api/inventory/barcodes?${new URLSearchParams({ starting: item.inventoryNo })}`,
      ),
    onSuccess: (result) => {
      flushSync(() => setStickers(result.labels));
      printBarcodeSheet(result.labels);
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const printInventoryItem = (item: InventoryItem) => {
    labelPreview.mutate(item);
  };
  const groups = useQuery({
    queryKey: ["product-groups"],
    queryFn: () => apiFetch<{ groups: ProductGroup[] }>("/api/product-groups"),
  });
  const categories = groups.data?.groups ?? [];
  const products = useQuery({
    queryKey: ["products", "stock-filter", groupId],
    enabled: Boolean(groupId),
    queryFn: () => apiFetch<{ products: Product[] }>(`/api/products?groupId=${groupId}&picker=1`),
  });
  const stock = useQuery({
    queryKey: ["inventory", deferred, groupId, productId, sort, page, status],
    queryFn: () => {
      const params = new URLSearchParams();
      if (deferred.trim()) params.set("q", deferred.trim());
      if (status !== "all") params.set("status", status);
      if (groupId) params.set("groupId", groupId);
      if (productId) params.set("productId", productId);
      params.set("sort", sort);
      params.set("page", String(page));
      return apiFetch<{ items: InventoryItem[]; total: number }>(
        `/api/inventory?${params.toString()}`,
      );
    },
  });
  const rows = stock.data?.items ?? [];

  return (
    <div className="space-y-4">
      <section
        aria-labelledby="inventory-list-heading"
        className="min-w-0 overflow-hidden rounded-xl border bg-card"
      >
        <div className="space-y-3 border-b p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id="inventory-list-heading" className="font-semibold">
              Inventory list
            </h2>
            {stock.data ? (
              <span className="text-sm text-muted-foreground">
                {stock.data.total.toLocaleString("en-IN")} records
              </span>
            ) : null}
          </div>
          <ExportExcelButton
            filename="stock"
            load={async () => {
              const params = new URLSearchParams({ export: "1" });
              if (deferred.trim()) params.set("q", deferred.trim());
              if (status !== "all") params.set("status", status);
              if (groupId) params.set("groupId", groupId);
              if (productId) params.set("productId", productId);
              params.set("sort", sort);
              const data = await apiFetch<{ items: InventoryItem[] }>(
                `/api/inventory?${params.toString()}`,
              );
              return [
                {
                  name: "Stock",
                  columns: [
                    "Inventory no.",
                    "Code",
                    "Product",
                    "Group",
                    "Measurement",
                    "Price",
                    "Quantity",
                    "Status",
                  ],
                  rows: data.items.map((item) => [
                    item.inventoryNo,
                    item.productCode,
                    item.productName,
                    item.groupName,
                    item.unit,
                    item.price,
                    item.quantity,
                    item.status,
                  ]),
                },
              ];
            }}
          />
          {productScope && (
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary">
                {productScope.code} · {productScope.name}
              </Badge>
              <Button type="button" variant="ghost" size="sm" onClick={onClearProduct}>
                Show all stock numbers
              </Button>
            </div>
          )}
          <div className="grid items-center gap-2 md:grid-cols-2 2xl:grid-cols-[minmax(10rem,1fr)_10rem_10rem_11rem_10rem_auto]">
            <Input
              value={q}
              onChange={(event) => {
                setQ(event.target.value);
                setPage(1);
              }}
              aria-label="Find stock"
              placeholder="Inventory no., product code or name"
            />
            {!productScope && (
              <>
                <InventoryCategoryFilters
                  groups={categories}
                  categoryId={categoryId}
                  subcategoryId={subcategoryId}
                  onChange={(category, subcategory) => {
                    setCategoryId(category);
                    setSubcategoryId(subcategory);
                    setProductId("");
                    setPage(1);
                  }}
                />
                <Select
                  value={productId || "all"}
                  onValueChange={(value) => {
                    setProductId(value === "all" ? "" : value);
                    setPage(1);
                  }}
                  disabled={!groupId}
                >
                  <SelectTrigger aria-label="Filter by product" className="w-full">
                    <SelectValue placeholder={groupId ? "All products" : "Choose a group first"} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All products</SelectItem>
                    {(products.data?.products ?? []).map((product) => (
                      <SelectItem key={product.id} value={product.id}>
                        {product.code} · {product.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>
            )}
            <Select
              value={sort}
              onValueChange={(value) => {
                setSort(value as InventorySort);
                setPage(1);
              }}
            >
              <SelectTrigger className="w-full" aria-label="Sort inventory">
                <SelectValue placeholder="Sort inventory" />
              </SelectTrigger>
              <SelectContent>
                {INVENTORY_SORTS.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={status}
              onValueChange={(value) => {
                setStatus(value);
                setPage(1);
              }}
            >
              <SelectTrigger aria-label="Stock status" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All stock</SelectItem>
                <SelectItem value="available">Available</SelectItem>
                <SelectItem value="sold">Sold out</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {stock.isLoading ? <p className="p-4 text-sm text-muted-foreground">Loading…</p> : null}
        {stock.error instanceof Error ? (
          <p role="alert" className="p-4 text-sm text-destructive">
            {stock.error.message}
          </p>
        ) : null}
        {!stock.isLoading && rows.length === 0 ? (
          <p className="p-6 text-center text-sm text-muted-foreground">
            No stock matches these filters.
          </p>
        ) : null}
        {rows.length > 0 ? (
          <>
            <PhoneCards>
              {rows.map((item) => (
                <PhoneCard
                  key={item.id}
                  title={item.productName}
                  detail={`${item.inventoryNo} · ${item.productCode} · ${item.groupName} · ${unitLabel(item.unit)} · ${formatRupees(item.price)} · qty ${formatQty(item.quantity)} · ${item.status}`}
                >
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    disabled={labelPreview.isPending}
                    onClick={() => printInventoryItem(item)}
                  >
                    Print
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => setEditor(item)}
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
                          `Remove inventory ${item.inventoryNo}? This cannot be undone.`,
                        )
                      )
                        return;
                      void apiFetch(`/api/inventory/${item.id}`, { method: "DELETE" })
                        .then(() => queryClient.invalidateQueries({ queryKey: ["inventory"] }))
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
                <TableHeader className="bg-muted/40">
                  <TableRow>
                    <TableHead>Product</TableHead>
                    <TableHead>Inventory no.</TableHead>
                    <TableHead>Product code</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Unit</TableHead>
                    <TableHead>Rate</TableHead>
                    <TableHead>Stock</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="font-medium">{item.productName}</TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-sm">
                        {item.inventoryNo}
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-sm text-primary">
                        {item.productCode}
                      </TableCell>
                      <TableCell>{item.groupName}</TableCell>
                      <TableCell>{unitLabel(item.unit)}</TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">
                        {formatRupees(item.price)}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={item.status === "available" ? "secondary" : "outline"}
                          className="whitespace-nowrap capitalize"
                        >
                          {formatQty(item.quantity)} · {item.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end">
                          <Button
                            variant="ghost"
                            size="icon"
                            title="Print barcode"
                            aria-label={`Print barcode for ${item.inventoryNo}`}
                            disabled={labelPreview.isPending}
                            onClick={() => printInventoryItem(item)}
                          >
                            <Barcode aria-hidden />
                          </Button>
                          <Button
                            variant="ghost"
                            size="icon"
                            title="Edit stock"
                            aria-label={`Edit stock ${item.inventoryNo}`}
                            onClick={() => setEditor(item)}
                          >
                            <Pencil aria-hidden />
                          </Button>
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`More actions for ${item.inventoryNo}`}
                              >
                                <Ellipsis aria-hidden />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem
                                onSelect={() => {
                                  if (
                                    !window.confirm(
                                      `Remove inventory ${item.inventoryNo}? This cannot be undone.`,
                                    )
                                  )
                                    return;
                                  void apiFetch(`/api/inventory/${item.id}`, { method: "DELETE" })
                                    .then(() =>
                                      queryClient.invalidateQueries({ queryKey: ["inventory"] }),
                                    )
                                    .catch((reason: Error) => toast.error(reason.message));
                                }}
                              >
                                Remove
                              </DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </DeskTable>
          </>
        ) : null}
        {(stock.data?.total ?? 0) > PAGE_SIZE ? (
          <div className="border-t p-4">
            <ListFooter
              page={page}
              total={stock.data?.total ?? 0}
              shown={rows.length}
              onPage={setPage}
            />
          </div>
        ) : null}
      </section>
      {stickers.length > 0 ? (
        <div ref={previewRef} className="scroll-mt-4 space-y-3">
          <div className="flex items-center justify-between gap-3 print:hidden">
            <p className="text-sm text-muted-foreground">
              Preview · {stickers.length} barcode label{stickers.length === 1 ? "" : "s"}
            </p>
            <Button
              type="button"
              variant="outline"
              className="rounded-full"
              onClick={() => printBarcodeSheet(stickers)}
            >
              Print
            </Button>
          </div>
          <LabelSheet labels={stickers} />
        </div>
      ) : null}
      {addStock || editor !== null ? (
        <StockDialog
          item={editor === "new" ? null : editor}
          receivingProductId={receivingProductId}
          onOpenChange={(open) => {
            if (!open) {
              setEditor(null);
              onCloseAdd();
            }
          }}
          onSaved={(created) => {
            setEditor(null);
            onCloseAdd();
            if (created.length > 0) {
              setStickers(
                created.map((row) => ({
                  number: row.inventoryNo,
                  caption: row.productName,
                  price: row.price,
                })),
              );
            }
            void queryClient.invalidateQueries({ queryKey: ["inventory"] });
            void queryClient.invalidateQueries({ queryKey: ["inventory-summary"] });
          }}
        />
      ) : null}
    </div>
  );
}

function StockDialog({
  item,
  receivingProductId,
  onOpenChange,
  onSaved,
}: {
  item: InventoryItem | null;
  receivingProductId: string | undefined;
  onOpenChange: (open: boolean) => void;
  onSaved: (created: InventoryItem[]) => void;
}) {
  const [productQuery, setProductQuery] = useState("");
  const [productId, setProductId] = useState(item?.productId ?? receivingProductId ?? "");
  const [quantity, setQuantity] = useState(item ? String(item.quantity) : "");
  const [supplierName, setSupplierName] = useState("");
  const [supplierBillNo, setSupplierBillNo] = useState("");
  const [cost, setCost] = useState("");
  const initialProduct = useQuery({
    queryKey: ["products", "receive", receivingProductId],
    enabled: Boolean(receivingProductId),
    queryFn: () =>
      apiFetch<{ products: Product[] }>(`/api/products?productId=${receivingProductId}`),
  });
  const products = useQuery({
    queryKey: ["products", "picker", productQuery],
    enabled: !receivingProductId || Boolean(productQuery.trim()),
    queryFn: () => {
      const params = new URLSearchParams();
      params.set("picker", "1");
      if (productQuery.trim()) params.set("q", productQuery.trim());
      return apiFetch<{ products: Product[] }>(`/api/products?${params.toString()}`);
    },
  });
  const choices = products.data?.products ?? [];
  const preselected = initialProduct.data?.products[0];
  const listing =
    preselected && !choices.some((product) => product.id === preselected.id)
      ? [preselected, ...choices]
      : choices;
  const selected = listing.find((product) => product.id === productId);

  const save = useMutation({
    mutationFn: () => {
      const amount = Number(quantity);
      if (!productId || (!item && productId === receivingProductId && !preselected)) {
        throw new Error("Choose a product.");
      }
      if (!Number.isFinite(amount)) throw new Error("Enter a quantity.");
      const paid = cost.trim() === "" ? undefined : Number(cost);
      if (!item && paid === undefined) throw new Error("Enter the cost.");
      if (paid !== undefined && !Number.isFinite(paid)) throw new Error("Enter the cost.");
      const body = JSON.stringify({
        productId,
        inventoryNo: item?.inventoryNo ?? "",
        quantity: amount,
        supplierName: supplierName.trim(),
        supplierBillNo: supplierBillNo.trim(),
        ...(paid === undefined ? {} : { cost: paid }),
      });
      if (item) return apiFetch(`/api/inventory/${item.id}`, { method: "PATCH", body });
      return apiFetch("/api/inventory", { method: "POST", body });
    },
    onSuccess: (result) => {
      const created = item ? [] : ((result as { items?: InventoryItem[] }).items ?? []);
      toast.success(
        item
          ? "Stock updated."
          : created.length > 1
            ? `${created.length} ${created[0]?.unit === "MT" ? "MT" : "NO"} added.`
            : "Stock added.",
      );
      onSaved(created);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{item ? "Edit stock" : "Add stock"}</DialogTitle>
          <DialogDescription>
            {item
              ? "Quantity zero marks the number sold."
              : "Choose an existing product, then enter its cost and quantity. The product code is shown for confirmation, and inventory numbers are assigned automatically. NO gets one number each; MT stays on one number."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <Field label="Find product" id="stock-find">
            <Input
              id="stock-find"
              value={productQuery}
              onChange={(event) => setProductQuery(event.target.value)}
              placeholder="Code or name"
            />
          </Field>
          <Field label="Product" id="stock-product">
            <Select {...(productId ? { value: productId } : {})} onValueChange={setProductId}>
              <SelectTrigger id="stock-product">
                <SelectValue
                  placeholder={
                    products.isLoading || initialProduct.isLoading ? "Loading…" : "Choose"
                  }
                />
              </SelectTrigger>
              <SelectContent>
                {item && !choices.some((product) => product.id === item.productId) ? (
                  <SelectItem value={item.productId}>
                    {item.productCode} · {item.productName}
                  </SelectItem>
                ) : null}
                {listing.map((product) => (
                  <SelectItem key={product.id} value={product.id}>
                    {product.code} · {product.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          {receivingProductId &&
          (initialProduct.isError || (initialProduct.data && !preselected)) ? (
            <p role="alert" className="text-sm text-destructive">
              This product could not be loaded. Search by code or name to choose another product.
            </p>
          ) : null}
          {selected ? (
            <p className="text-xs text-muted-foreground">
              {selected.groupName} · {unitLabel(selected.unit)} · {formatRupees(selected.price)}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Inventory numbers are assigned automatically when stock is added.
          </p>
          {item ? (
            <>
              <Field label="Supplier" id="stock-supplier">
                <Input
                  id="stock-supplier"
                  value={supplierName}
                  onChange={(event) => setSupplierName(event.target.value)}
                />
              </Field>
              <Field label="Supplier bill no." id="stock-supplier-bill">
                <Input
                  id="stock-supplier-bill"
                  value={supplierBillNo}
                  onChange={(event) => setSupplierBillNo(event.target.value)}
                />
              </Field>
            </>
          ) : null}
          <Field label="Cost each" id="stock-cost">
            <Input
              id="stock-cost"
              value={cost}
              onChange={(event) => setCost(event.target.value)}
              inputMode="decimal"
              required={!item}
            />
          </Field>
          <Field label="Quantity" id="stock-qty">
            <Input
              id="stock-qty"
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              inputMode="decimal"
              required
            />
          </Field>
          <DialogFooter>
            <Button
              type="submit"
              className="rounded-full"
              disabled={
                save.isPending || (!item && productId === receivingProductId && !preselected)
              }
            >
              {save.isPending ? "Saving…" : item ? "Save" : "Add stock"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function BarcodePanel() {
  const [starting, setStarting] = useState("");
  const [quantity, setQuantity] = useState("");
  const [labels, setLabels] = useState<BarcodeLabel[]>([]);
  const print = useMutation({
    mutationFn: (_shouldPrint: boolean) => {
      const params = new URLSearchParams({ starting: starting.trim() });
      if (quantity) params.set("quantity", quantity);
      return apiFetch<{ numbers: string[]; labels: BarcodeLabel[] }>(
        `/api/inventory/barcodes?${params.toString()}`,
      );
    },
    onSuccess: (result, shouldPrint) => {
      flushSync(() => setLabels(result.labels));
      if (shouldPrint) printBarcodeSheet(result.labels);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Any inventory number prints one label for each NO still in stock, counting up from that
        number. Quantity 1 prints that number once. Fabric prints once, because its quantity is MT.
        A product code lists every number for that code.
      </p>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setLabels([]);
          print.mutate(false);
        }}
      >
        <Field label="Product code or inventory no." id="barcode-start">
          <Input
            id="barcode-start"
            value={starting}
            onChange={(event) => {
              setStarting(event.target.value);
              setLabels([]);
            }}
            className="w-48"
            placeholder="SR-0002 or IN0021288"
            disabled={print.isPending}
            required
          />
        </Field>
        <Field label="Label count (optional)" id="barcode-quantity">
          <Input
            id="barcode-quantity"
            type="number"
            min={1}
            max={200}
            step={1}
            value={quantity}
            onChange={(event) => {
              setQuantity(event.target.value);
              setLabels([]);
            }}
            className="w-36"
            placeholder="Auto"
            disabled={print.isPending}
          />
        </Field>
        <Button type="submit" className="rounded-full" disabled={print.isPending}>
          {print.isPending ? "Preparing preview…" : "Show"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="rounded-full"
          disabled={print.isPending}
          onClick={(event) => {
            if (!event.currentTarget.form?.reportValidity()) return;
            if (labels.length === 0) {
              print.mutate(true);
              return;
            }
            printBarcodeSheet(labels);
          }}
        >
          Print
        </Button>
        {labels.length > 0 ? (
          <ExportExcelButton
            filename="barcode-labels"
            load={async () => [
              {
                name: "Labels",
                columns: ["Inventory no."],
                rows: labels.map(({ number }) => [number]),
              },
            ]}
          />
        ) : null}
      </form>
      {labels.length > 0 ? (
        <section className="space-y-3" aria-label="Barcode label preview">
          <div className="text-sm font-medium">
            Preview · {labels.length} label
            {labels.length === 1 ? "" : "s"}
          </div>
          <LabelSheet labels={labels} />
        </section>
      ) : null}
    </div>
  );
}

type StockGroup = { id: string; name: string; quantity: number; amount: number };

function CurrentStockPanel() {
  const [groupId, setGroupId] = useState<string | null>(null);
  const [page, setPage] = useState(1);
  const summary = useQuery({
    queryKey: ["inventory-summary"],
    queryFn: () =>
      apiFetch<{ groups: StockGroup[]; slips: number; quantity: number }>("/api/inventory/summary"),
  });
  const detail = useQuery({
    queryKey: ["inventory", "available", groupId, page],
    enabled: Boolean(groupId),
    queryFn: () =>
      apiFetch<{ items: InventoryItem[]; total: number }>(
        `/api/inventory?groupId=${groupId}&available=1&directGroup=1&page=${page}`,
      ),
  });
  const groups = summary.data?.groups ?? [];
  const totalQuantity = summary.data?.quantity ?? 0;
  const totalValue =
    groups.reduce((paise, group) => paise + Math.round(group.amount * 100), 0) / 100;
  const selected = groups.find((group) => group.id === groupId);

  if (groupId) {
    const rows = detail.data?.items ?? [];
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <Button
            variant="outline"
            className="rounded-full"
            onClick={() => {
              setGroupId(null);
              setPage(1);
            }}
          >
            Back
          </Button>
          <p className="text-sm text-muted-foreground">
            {selected?.name ?? "Group"} · available stock
          </p>
          <ExportExcelButton
            filename="current-stock"
            load={async () => {
              const data = await apiFetch<{ items: InventoryItem[] }>(
                `/api/inventory?groupId=${groupId}&available=1&directGroup=1&export=1`,
              );
              return [
                {
                  name: "Current stock",
                  columns: ["Inventory no.", "Code", "Product", "Qty", "Price", "Amount"],
                  rows: data.items.map((item) => [
                    item.inventoryNo,
                    item.productCode,
                    item.productName,
                    item.quantity,
                    item.price,
                    lineAmount(item.quantity, item.price),
                  ]),
                },
              ];
            }}
          />
        </div>
        {detail.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
        {rows.length === 0 && !detail.isLoading ? (
          <p className="text-sm text-muted-foreground">No available stock in this group.</p>
        ) : null}
        {rows.length > 0 ? (
          <>
            <PhoneCards>
              {rows.map((item) => (
                <PhoneCard
                  key={item.id}
                  title={item.inventoryNo}
                  detail={`${item.productCode} · ${item.productName} · qty ${formatQty(item.quantity)} · ${formatRupees(item.price)} · ${formatRupees(lineAmount(item.quantity, item.price))}`}
                />
              ))}
            </PhoneCards>
            <DeskTable>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Inventory no.</TableHead>
                    <TableHead>Code</TableHead>
                    <TableHead>Product</TableHead>
                    <TableHead>Qty</TableHead>
                    <TableHead>Price</TableHead>
                    <TableHead>Amount</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="whitespace-nowrap font-mono text-sm font-medium">
                        {item.inventoryNo}
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-sm">
                        {item.productCode}
                      </TableCell>
                      <TableCell>{item.productName}</TableCell>
                      <TableCell>{formatQty(item.quantity)}</TableCell>
                      <TableCell>{formatRupees(item.price)}</TableCell>
                      <TableCell>{formatRupees(lineAmount(item.quantity, item.price))}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </DeskTable>
          </>
        ) : null}
        <ListFooter
          page={page}
          total={detail.data?.total ?? 0}
          shown={rows.length}
          onPage={setPage}
        />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {summary.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {summary.error instanceof Error ? (
        <p className="text-sm text-destructive">{summary.error.message}</p>
      ) : null}
      {!summary.isLoading && groups.length === 0 ? (
        <p className="text-sm text-muted-foreground">No available stock.</p>
      ) : null}
      {groups.length > 0 ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {formatQty(totalQuantity)} on the shelf across{" "}
            {summary.data?.slips.toLocaleString("en-IN")} inventory numbers. NO counts as 1 and
            fabric counts as MT, so this is not the number of rows on the stock list. Sold numbers
            stay on that list and are not in this total. Total stock value:{" "}
            <strong>{formatRupees(totalValue)}</strong>.
          </p>
          <ExportExcelButton
            filename="current-stock"
            load={async () => [
              {
                name: "Current stock",
                columns: ["Group", "Quantity", "Amount"],
                rows: [
                  ...groups.map((group) => [group.name, group.quantity, group.amount]),
                  ["Total", totalQuantity, totalValue],
                ],
              },
            ]}
          />
          <PhoneCards>
            {groups.map((group) => (
              <PhoneCard
                key={group.id}
                title={group.name}
                detail={`${formatQty(group.quantity)} · ${formatRupees(group.amount)}`}
              >
                <Button
                  variant="outline"
                  size="sm"
                  className="rounded-full"
                  onClick={() => {
                    setPage(1);
                    setGroupId(group.id);
                  }}
                >
                  Open
                </Button>
              </PhoneCard>
            ))}
          </PhoneCards>
          <DeskTable>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Sl.no.</TableHead>
                  <TableHead>Product group</TableHead>
                  <TableHead>Quantity</TableHead>
                  <TableHead>Amount</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {groups.map((group, index) => (
                  <TableRow key={group.id}>
                    <TableCell>{index + 1}</TableCell>
                    <TableCell className="font-medium">{group.name}</TableCell>
                    <TableCell>{formatQty(group.quantity)}</TableCell>
                    <TableCell>{formatRupees(group.amount)}</TableCell>
                    <TableCell className="text-right">
                      <Button
                        variant="outline"
                        size="sm"
                        className="rounded-full"
                        onClick={() => {
                          setPage(1);
                          setGroupId(group.id);
                        }}
                      >
                        Open
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </DeskTable>
        </div>
      ) : null}
    </div>
  );
}

function PurchasesPanel() {
  const today = shopToday();
  const start = monthStart(today);
  const [from, setFrom] = useState(start);
  const [to, setTo] = useState(today);
  const [range, setRange] = useState({ from: start, to: today });
  const purchases = useQuery({
    queryKey: ["purchases", range],
    queryFn: () => {
      const params = new URLSearchParams({ from: range.from, to: range.to });
      return apiFetch<{ purchases: PurchaseLine[]; truncated: boolean }>(
        `/api/inventory/purchases?${params.toString()}`,
      );
    },
  });
  const rows = purchases.data?.purchases ?? [];

  return (
    <div className="space-y-4">
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          setRange({ from, to });
        }}
      >
        <Field label="From date" id="purchase-from">
          <Input
            id="purchase-from"
            type="date"
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            required
          />
        </Field>
        <Field label="To date" id="purchase-to">
          <Input
            id="purchase-to"
            type="date"
            value={to}
            onChange={(event) => setTo(event.target.value)}
            required
          />
        </Field>
        <Button type="submit" className="rounded-full">
          Get
        </Button>
        <ExportExcelButton
          filename="purchases"
          load={async () => [
            {
              name: "Purchases",
              columns: [
                "Date",
                "Product code",
                "Product group",
                "Product name",
                "Supplier",
                "Supplier bill",
                "Cost",
                "Quantity",
                "Measurement",
                "Inventory nos.",
              ],
              rows: rows.map((row) => [
                row.date,
                row.productCode,
                row.groupName,
                row.productName,
                receiptBlank(row.supplierName),
                receiptBlank(row.supplierBillNo),
                row.cost,
                row.quantity,
                row.unit,
                formatPurchaseNumbers(row.inventoryNos),
              ]),
            },
          ]}
        />
      </form>
      {purchases.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
      {purchases.error instanceof Error ? (
        <p className="text-sm text-destructive">{purchases.error.message}</p>
      ) : null}
      {purchases.data?.truncated ? (
        <p className="text-sm text-muted-foreground">
          Showing the first 2,000 stock rows in this range.
        </p>
      ) : null}
      {!purchases.isLoading && rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">No purchases in this range.</p>
      ) : null}
      {rows.length > 0 ? (
        <>
          <PhoneCards>
            {rows.map((row, index) => (
              <PhoneCard
                key={`${row.date}-${row.productId}-${index}`}
                title={row.productName}
                detail={`${row.date} · ${row.productCode} · ${row.groupName} · ${formatQty(row.quantity)} ${row.unit} · ${receiptBlank(row.supplierName)} · ${formatPurchaseNumbers(row.inventoryNos)}`}
              />
            ))}
          </PhoneCards>
          <DeskTable>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Sl.no.</TableHead>
                  <TableHead>Date</TableHead>
                  <TableHead>Code</TableHead>
                  <TableHead>Group</TableHead>
                  <TableHead>Product</TableHead>
                  <TableHead>Supplier</TableHead>
                  <TableHead>Bill</TableHead>
                  <TableHead>Cost</TableHead>
                  <TableHead>Quantity</TableHead>
                  <TableHead>Inventory nos.</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row, index) => (
                  <TableRow key={`${row.date}-${row.productId}`}>
                    <TableCell>{index + 1}</TableCell>
                    <TableCell>{row.date}</TableCell>
                    <TableCell>{row.productCode}</TableCell>
                    <TableCell>{row.groupName}</TableCell>
                    <TableCell className="font-medium">{row.productName}</TableCell>
                    <TableCell>{receiptBlank(row.supplierName)}</TableCell>
                    <TableCell>{receiptBlank(row.supplierBillNo)}</TableCell>
                    <TableCell>
                      {row.cost == null ? "Not recorded" : formatRupees(row.cost)}
                    </TableCell>
                    <TableCell>
                      {formatQty(row.quantity)} {row.unit}
                    </TableCell>
                    <TableCell className="whitespace-nowrap font-mono text-sm">
                      {formatPurchaseNumbers(row.inventoryNos)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </DeskTable>
        </>
      ) : null}
    </div>
  );
}

function receiptBlank(value: string): string {
  return value.trim() ? value : "Not recorded";
}

function formatQty(value: number): string {
  return Number.isInteger(value) ? String(value) : String(value);
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
