import { useDeferredValue, useState, type ReactNode } from "react";
import { Barcode, Pencil, Plus } from "lucide-react";

import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import {
  barcodeSelection,
  purchaseInventoryLabel,
  INVENTORY_SORTS,
  type InventoryItem,
  type InventorySort,
  type PurchaseLine,
} from "@/lib/inventory";
import { formatRupees, unitLabel, type Product, type ProductGroup } from "@/lib/products";
import { monthStart } from "@/lib/reports";
import { lineAmount, shopToday } from "@/lib/sales";
import { type BarcodeLabel } from "@/components/app/BarcodeLabel";
import { barcodeLabelsDocument } from "@/lib/barcode-labels";
import { printHtmlInSameTab } from "@/components/app/ShopSlip";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { InventoryCategoryFilters } from "@/components/app/InventoryCategoryFilters";
import { ListFooter } from "@/components/app/ListFooter";
import { PAGE_SIZE } from "@/lib/paging";
import { DeskTable, PhoneCard, PhoneCards } from "@/components/app/PhoneList";
import { Badge } from "@/components/ui/badge";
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
  const { receive } = Route.useSearch();
  const navigate = Route.useNavigate();
  const [tab, setTab] = useState("stock");
  const [addStock, setAddStock] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  function choose(numbers: string[]) {
    setSelection(numbers);
    setTab("barcodes");
  }
  const activeTab = receive ? "stock" : tab;
  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-semibold">Inventory</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Manage stock numbers, purchase receipts, and barcode labels.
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
          <TabsTrigger value="stock">Stock numbers</TabsTrigger>
          <TabsTrigger value="purchases">Purchases</TabsTrigger>
          <TabsTrigger value="barcodes">Barcodes</TabsTrigger>
          <TabsTrigger value="checks">Stock checks</TabsTrigger>
        </TabsList>
        <TabsContent value="stock">
          <StockPanel
            choose={choose}
            addStock={addStock || Boolean(receive)}
            receivingProductId={receive}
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
        <TabsContent value="purchases">
          <PurchasesPanel choose={choose} />
        </TabsContent>
        <TabsContent value="barcodes">
          <BarcodePanel initial={selection} />
        </TabsContent>
        <TabsContent value="checks">
          <Checks choose={choose} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

type Picker = { choose: (numbers: string[]) => void };
function StockPanel({
  choose,
  addStock,
  receivingProductId,
  onCloseAdd,
}: Picker & {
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
  const productId = filteredProductId;
  const [sort, setSort] = useState<InventorySort>("latest");
  const [page, setPage] = useState(1);
  const [status, setStatus] = useState("all");
  const [editor, setEditor] = useState<InventoryItem | "new" | null>(null);
  const [picked, pick] = useState<string[]>([]);
  function select(item: InventoryItem) {
    return (
      <input
        type="checkbox"
        className="mr-2 accent-primary"
        aria-label={"Select " + item.inventoryNo}
        disabled={item.status === "retired"}
        checked={picked.includes(item.inventoryNo)}
        onChange={(e) =>
          pick(
            e.target.checked
              ? [...picked, item.inventoryNo]
              : picked.filter((n) => n !== item.inventoryNo),
          )
        }
      />
    );
  }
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
        {picked.length > 0 ? (
          <div className="flex gap-2 p-3">
            <Button disabled={picked.length > 200} onClick={() => choose(picked)}>
              Preview selected ({picked.length}/200)
            </Button>
            <Button variant="outline" onClick={() => pick([])}>
              Clear
            </Button>
          </div>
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
                  title={
                    <>
                      {select(item)}
                      {item.productName}
                    </>
                  }
                  detail={`${item.inventoryNo} · ${item.productCode} · ${item.groupName} · ${unitLabel(item.unit)} · ${formatRupees(item.price)} · qty ${formatQty(item.quantity)} · ${item.status}`}
                >
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    disabled={item.status === "retired"}
                    onClick={() => choose([item.inventoryNo])}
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
                </PhoneCard>
              ))}
            </PhoneCards>
            <DeskTable>
              <Table>
                <TableHeader className="bg-muted/40">
                  <TableRow>
                    <TableHead>Inventory no.</TableHead>
                    <TableHead>Code</TableHead>
                    <TableHead>Product</TableHead>
                    <TableHead>Group</TableHead>
                    <TableHead>Unit</TableHead>
                    <TableHead>Price</TableHead>
                    <TableHead>Quantity</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((item) => (
                    <TableRow key={item.id}>
                      <TableCell className="whitespace-nowrap font-mono text-sm">
                        {select(item)}
                        {item.inventoryNo}
                      </TableCell>
                      <TableCell className="whitespace-nowrap font-mono text-sm text-primary">
                        {item.productCode}
                      </TableCell>
                      <TableCell className="font-medium">{item.productName}</TableCell>
                      <TableCell>{item.groupName}</TableCell>
                      <TableCell>{unitLabel(item.unit)}</TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">
                        {formatRupees(item.price)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap tabular-nums">
                        {formatQty(item.quantity)}
                      </TableCell>
                      <TableCell>
                        <Badge
                          variant={item.status === "available" ? "secondary" : "outline"}
                          className="whitespace-nowrap capitalize"
                        >
                          {item.status}
                        </Badge>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex justify-end">
                          <Button
                            variant="ghost"
                            size="icon"
                            title="Print barcode"
                            aria-label={`Print barcode for ${item.inventoryNo}`}
                            disabled={item.status === "retired"}
                            onClick={() => choose([item.inventoryNo])}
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
              choose(created.map((row) => row.inventoryNo));
            }
            void queryClient.invalidateQueries({ queryKey: ["inventory"] });
            void queryClient.invalidateQueries({ queryKey: ["products"] });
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
              disabled={!!item}
              value={productQuery}
              onChange={(event) => setProductQuery(event.target.value)}
              placeholder="Code or name"
            />
          </Field>
          <Field label="Product" id="stock-product">
            <Select
              disabled={!!item}
              {...(productId ? { value: productId } : {})}
              onValueChange={setProductId}
            >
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

type Verified = BarcodeLabel & {
  price: number;
  name: string;
  quantity: number;
  unit: string;
  reprint: boolean;
};
type PreviewLabel = Verified | { number: string; reprint: false };
function BarcodePanel({ initial }: { initial: string[] }) {
  const [input, setInput] = useState(initial.join("\n"));
  const [reason, setReason] = useState("");
  const [labels, setLabels] = useState<PreviewLabel[]>([]);
  const [copiesInput, setCopiesInput] = useState("1");
  const [barcodeOnly, setBarcodeOnly] = useState(false);
  const copies = /^\d+$/.test(copiesInput) ? Number(copiesInput) : 0;
  const labelCount = labels.length * copies;
  const validCopies = copies >= 1 && copies <= 200 && labelCount <= 200;
  const request = useMutation({
    mutationFn: async (print: boolean) => {
      const numbers = barcodeSelection.safeParse(input.trim().split(/[\s,]+/));
      if (!numbers.success)
        throw new Error("Enter 1–200 distinct IN numbers. Ranges and placeholders are blocked.");
      if (!validCopies || numbers.data.length * copies > 200)
        throw new Error("Enter a whole number of copies and print at most 200 labels per batch.");
      if (print && !labels.length) throw new Error("Preview the selection first.");
      if (barcodeOnly) {
        return { labels: numbers.data.map((number) => ({ number, reprint: false as const })) };
      }
      return apiFetch<{ labels: Verified[] }>("/api/inventory/barcodes", {
        method: "POST",
        body: JSON.stringify({
          numbers: numbers.data,
          ...(print ? { preview: labels, reason } : {}),
        }),
      });
    },
    onSuccess: (result, print) => {
      if (print) {
        setLabels([]);
        setReason("");
        printBarcodeSheet(
          result.labels.flatMap((label) => Array.from({ length: copies }, () => label)),
        );
      } else setLabels(result.labels);
    },
    onError: () => setLabels([]),
  });
  const replace = labels.some((row) => row.reprint);
  return (
    <section className="space-y-4 rounded-2xl border bg-card p-5">
      <h2 className="font-semibold">Print barcode labels</h2>
      <p className="text-sm text-muted-foreground">
        Enter the barcode numbers and choose how many copies of each to print.
      </p>
      <textarea
        className="w-full rounded-xl border bg-background p-3 font-mono"
        aria-label="Inventory numbers"
        rows={5}
        placeholder="One IN number per line"
        disabled={request.isPending}
        value={input}
        onChange={(e) => {
          setInput(e.target.value);
          setLabels([]);
          setReason("");
          request.reset();
        }}
      />
      <Field label="Copies per barcode" id="barcode-copies">
        <Input
          id="barcode-copies"
          type="number"
          inputMode="numeric"
          min={1}
          max={200}
          step={1}
          className="max-w-40"
          disabled={request.isPending}
          value={copiesInput}
          onChange={(e) => setCopiesInput(e.target.value)}
        />
      </Field>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={barcodeOnly}
          disabled={request.isPending}
          onChange={(e) => {
            setBarcodeOnly(e.target.checked);
            setLabels([]);
            setReason("");
            request.reset();
          }}
        />
        Barcode only (no product or price lookup)
      </label>
      {!validCopies ? (
        <p className="text-sm text-destructive">
          Enter a whole number of copies, up to 200 labels per batch.
        </p>
      ) : null}
      <Button
        disabled={request.isPending || !input.trim() || !validCopies}
        onClick={() => request.mutate(false)}
      >
        Preview labels
      </Button>
      {request.error ? (
        <p role="alert" className="text-destructive">
          {request.error.message}
        </p>
      ) : null}
      {labels.length > 0 ? (
        <>
          <p className="font-medium">
            {labelCount} {labelCount === 1 ? "label" : "labels"} to print
          </p>
          <div className="max-h-64 overflow-auto">
            {labels.map((l) => (
              <div className="border-b py-2 text-sm" key={l.number}>
                {l.number} · {copies} {copies === 1 ? "copy" : "copies"}
                {"name" in l ? (
                  <>
                    {" "}
                    · {l.caption} · {l.name} · {formatRupees(l.price)} · {l.quantity} {l.unit}
                    {l.reprint ? " · Replacement" : ""}
                  </>
                ) : null}
              </div>
            ))}
          </div>
          {replace ? (
            <Field
              label="Replacement reason (required for existing or previously printed labels)"
              id="reason"
            >
              <Input
                id="reason"
                placeholder="For example, damaged sticker"
                value={reason}
                maxLength={160}
                onChange={(e) => setReason(e.target.value)}
              />
            </Field>
          ) : null}
          <Button
            disabled={request.isPending || !validCopies || (replace && reason.trim().length < 4)}
            onClick={() => request.mutate(true)}
          >
            Confirm and print {labelCount}
          </Button>
          {!barcodeOnly ? (
            <p className="text-xs text-muted-foreground">
              Print requests are logged when the print dialog opens, including cancelled requests.
            </p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
type Issue = {
  id: string;
  inventory_no: string;
  code: string;
  unit: string;
  quantity: number;
  status: string;
  received_quantity: number;
  billed: number;
  bills: string | null;
  review: string | null;
  issue: string;
};
type Report = {
  issues: Issue[];
  days: string[];
  history: {
    at: string;
    action: string;
    actor_id: string;
    detail: { number: string; reason?: string; evidence?: string; replacement_numbers?: string[] };
  }[];
};
function Checks({ choose }: Picker) {
  const [day, setDay] = useState("");
  const [q, setQ] = useState("");
  const client = useQueryClient();
  const report = useQuery({
    queryKey: ["stock-checks", day],
    queryFn: () => apiFetch<Report>("/api/inventory/checks?day=" + day),
    retry: false,
  });
  const review = useMutation({
    mutationFn: (body: object) =>
      apiFetch<{ numbers: string[] }>("/api/inventory/checks", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: ({ numbers }) => {
      void client.invalidateQueries();
      toast.success("Review recorded.");
      if (numbers.length) choose(numbers);
    },
    onError: (e: Error) => toast.error(e.message),
  });
  function verify(row: Issue) {
    const split = row.unit === "NO" && row.quantity > 1;
    const count = window.prompt(
      "Enter the physical count for " + row.inventory_no + " (" + row.unit + ").",
    );
    if (!count) return;
    if (Number(count) !== row.quantity)
      return void toast.error("Count differs. Keep the hold and reconcile the receipt.");
    const evidence = window.prompt(
      "Record the supplier receipt and label evidence. Confirm the product and unit match. Do not enter customer details.",
    );
    if (
      !evidence ||
      !window.confirm(
        split
          ? "Retire this lot and issue " + count + " unique piece numbers?"
          : "Confirm " +
              row.code +
              " and " +
              row.unit +
              " match the physical label and receipt? This clears only the label hold.",
      )
    )
      return;
    review.mutate({ id: row.id, count: Number(count), evidence, split });
  }
  if (report.error) return <p role="alert">{report.error.message}</p>;
  if (!report.data) return <p>Checking stock…</p>;
  const rows = report.data.issues ?? [];
  const shown = rows.filter((r) =>
    [r.inventory_no, r.code, r.issue, r.bills].join(" ").toLowerCase().includes(q.toLowerCase()),
  );
  return (
    <section className="space-y-4 rounded-2xl border bg-card p-5">
      <h2 className="font-semibold">Stock checks · {rows.length} records to review</h2>
      <p className="text-sm">
        Compare the physical label, receipt, bills and returns. Only confirm an exact match. Keep
        disputed items aside. Daily snapshots run at 12:05 am IST.
      </p>
      <div className="flex flex-wrap gap-2">
        <select
          className="rounded-lg border bg-background p-2"
          aria-label="Report date"
          value={day}
          onChange={(e) => setDay(e.target.value)}
        >
          <option value="">Live inventory</option>
          {report.data.days?.map((d) => (
            <option key={d}>{d}</option>
          ))}
        </select>
        <Input
          className="max-w-sm"
          placeholder="Number, code, bill or issue"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <Button variant="outline" onClick={() => void report.refetch()}>
          Refresh
        </Button>
      </div>
      <div className="max-h-[55vh] divide-y overflow-auto">
        {shown.map((row) => (
          <article key={row.id} className="space-y-1 py-3 text-sm">
            <b>
              {row.inventory_no} · {row.code} · {row.status}
            </b>
            <p>{row.issue}</p>
            <p className="text-muted-foreground">
              Received {row.received_quantity} · Billed {row.billed} · Remaining {row.quantity}{" "}
              {row.unit} · Bills {row.bills || "—"}
            </p>
            {!day && row.review && row.status === "available" && row.quantity > 0 ? (
              <Button
                size="sm"
                variant="outline"
                disabled={review.isPending}
                onClick={() => verify(row)}
              >
                {row.unit === "NO" && row.quantity > 1
                  ? "Verify and split lot"
                  : "Verify label and unit"}
              </Button>
            ) : null}
          </article>
        ))}
      </div>
      <details>
        <summary className="cursor-pointer font-medium">
          Latest 200 label requests and reviews
        </summary>
        {report.data.history?.map((h, i) => (
          <p className="border-b py-2 text-sm" key={i}>
            {new Date(h.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST · {h.action}{" "}
            · {h.detail.number} · {h.detail.reason || h.detail.evidence} · User {h.actor_id}{" "}
            {h.detail.replacement_numbers?.join(", ")}
          </p>
        ))}
      </details>
    </section>
  );
}
type StockGroup = { id: string; name: string; quantity: number; amount: number };

function PurchasesPanel({ choose }: Picker) {
  function receiptButton(row: PurchaseLine) {
    return row.legacyId ? (
      <span className="text-xs text-muted-foreground">
        Historical range · check individual labels
      </span>
    ) : (
      <Button variant="outline" size="sm" onClick={() => choose(row.inventoryNos)}>
        Review labels ({row.inventoryNos.length})
      </Button>
    );
  }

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
                purchaseInventoryLabel(row),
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
          The purchase list reached the stock row limit for this date range.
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
                detail={`${row.date} · ${row.productCode} · ${row.groupName} · ${formatQty(row.quantity)} ${row.unit} · ${receiptBlank(row.supplierName)} · ${purchaseInventoryLabel(row)}`}
              >
                {receiptButton(row)}
              </PhoneCard>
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
                  <TableRow key={`${row.date}-${row.productId}-${index}`}>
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
                      {purchaseInventoryLabel(row)}
                      <div>{receiptButton(row)}</div>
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
