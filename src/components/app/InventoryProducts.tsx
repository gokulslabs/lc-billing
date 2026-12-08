import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Barcode, Pencil, Plus } from "lucide-react";
import { apiFetch } from "@/lib/api";
import type { ProductStock } from "@/lib/inventory";
import { formatRupees, type ProductGroup } from "@/lib/products";
import { ListFooter } from "@/components/app/ListFooter";
import { DeskTable, PhoneCard, PhoneCards } from "@/components/app/PhoneList";
import { ProductDialog } from "@/components/app/ProductDialog";
import { InventoryCategoryFilters } from "@/components/app/InventoryCategoryFilters";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

const quantityFormat = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 3 });

function StockQuantity({ product }: { product: ProductStock }) {
  const { availableQuantity, unit } = product;
  if (availableQuantity === 0) return <Badge variant="outline">Sold out</Badge>;
  const quantity = quantityFormat.format(availableQuantity);
  if (unit === "NO" && availableQuantity <= 5) {
    return <Badge variant="secondary">{quantity} pcs left</Badge>;
  }
  return (
    <span className="whitespace-nowrap">
      {quantity} {unit === "MT" ? "m" : "pcs"}
    </span>
  );
}

export function InventoryProducts({
  onViewStock,
  onAddStock,
}: {
  onViewStock: (product: ProductStock) => void;
  onAddStock: (product: ProductStock) => void;
}) {
  const [search, setSearch] = useState("");
  const q = useDebouncedValue(search.trim());
  const [categoryId, setCategoryId] = useState("");
  const [subcategoryId, setSubcategoryId] = useState("");
  const [stock, setStock] = useState("all");
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<ProductStock | null>(null);
  const groupId = subcategoryId || categoryId;
  const groupsQuery = useQuery({
    queryKey: ["product-groups"],
    queryFn: () => apiFetch<{ groups: ProductGroup[] }>("/api/product-groups"),
  });
  const products = useQuery({
    queryKey: ["inventory", "products", q, groupId, stock, page],
    queryFn: () => {
      const params = new URLSearchParams({ q, groupId, stock, page: String(page) });
      return apiFetch<{ products: ProductStock[]; total: number }>(
        `/api/inventory/products?${params}`,
      );
    },
  });
  const groups = groupsQuery.data?.groups ?? [];
  const rows = products.data?.products ?? [];

  function actions(product: ProductStock) {
    return (
      <>
        <Button
          variant="ghost"
          size="icon"
          title="Stock numbers and barcodes"
          aria-label={`Stock numbers and barcodes for ${product.name}`}
          onClick={() => onViewStock(product)}
        >
          <Barcode aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          title="Add stock"
          aria-label={`Add stock for ${product.name}`}
          onClick={() => onAddStock(product)}
        >
          <Plus aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          title="Edit product"
          aria-label={`Edit ${product.name}`}
          onClick={() => setEditor(product)}
          disabled={!groups.length}
        >
          <Pencil aria-hidden />
        </Button>
      </>
    );
  }

  return (
    <section aria-label="Stock by product" className="min-w-0 rounded-xl border bg-card">
      <div className="space-y-3 p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="font-semibold">Stock by product</h2>
          {products.data && (
            <span className="text-sm text-muted-foreground">{products.data.total} products</span>
          )}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-[minmax(12rem,1fr)_11rem_11rem_10rem]">
          <Input
            aria-label="Search stock by product"
            placeholder="Name, SKU, size or sold out"
            maxLength={80}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(1);
            }}
          />
          <InventoryCategoryFilters
            groups={groups}
            categoryId={categoryId}
            subcategoryId={subcategoryId}
            onChange={(category, subcategory) => {
              setCategoryId(category);
              setSubcategoryId(subcategory);
              setPage(1);
            }}
          />
          <Select
            value={stock}
            onValueChange={(value) => {
              setStock(value);
              setPage(1);
            }}
          >
            <SelectTrigger aria-label="Product stock status" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All stock</SelectItem>
              <SelectItem value="available">In stock</SelectItem>
              <SelectItem value="sold-out">Sold out</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {groupsQuery.isError && (
          <p role="status" className="text-sm text-muted-foreground">
            Categories could not be loaded.
          </p>
        )}
        {products.isLoading && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading products…
          </p>
        )}
        {products.error instanceof Error && (
          <p role="alert" className="text-sm text-destructive">
            {products.error.message}
          </p>
        )}
        {products.isSuccess && !rows.length && (
          <p className="text-sm text-muted-foreground">No products match these filters.</p>
        )}
      </div>
      {rows.length > 0 && (
        <>
          <PhoneCards>
            {rows.map((product) => (
              <PhoneCard
                key={product.id}
                title={product.name}
                detail={[
                  product.code,
                  product.categoryName,
                  product.subcategoryName,
                  product.size,
                  formatRupees(product.price),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              >
                <StockQuantity product={product} />
                {actions(product)}
              </PhoneCard>
            ))}
          </PhoneCards>
          <DeskTable>
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40">
                  <TableHead>Product</TableHead>
                  <TableHead>SKU</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Size</TableHead>
                  <TableHead>Price</TableHead>
                  <TableHead>Available</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((product) => (
                  <TableRow key={product.id}>
                    <TableCell className="font-medium">{product.name}</TableCell>
                    <TableCell className="whitespace-nowrap font-mono text-sm">
                      {product.code}
                    </TableCell>
                    <TableCell>
                      {product.categoryName}
                      {product.subcategoryName && (
                        <p className="text-xs text-muted-foreground">{product.subcategoryName}</p>
                      )}
                    </TableCell>
                    <TableCell>{product.size || "—"}</TableCell>
                    <TableCell className="whitespace-nowrap">
                      {formatRupees(product.price)}
                    </TableCell>
                    <TableCell>
                      <StockQuantity product={product} />
                    </TableCell>
                    <TableCell className="text-right whitespace-nowrap">
                      {actions(product)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </DeskTable>
        </>
      )}
      {products.data && (
        <div className="border-t p-4">
          <ListFooter
            page={page}
            total={products.data.total}
            shown={rows.length}
            onPage={setPage}
          />
        </div>
      )}
      {editor && (
        <ProductDialog
          open
          product={editor}
          groups={groups}
          onOpenChange={(open) => {
            if (!open) setEditor(null);
          }}
          onSaved={() => setEditor(null)}
        />
      )}
    </section>
  );
}
