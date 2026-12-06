import { useState, type ReactNode } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import { UNITS, unitLabel, type Product, type ProductGroup, type Unit } from "@/lib/products";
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

export function ProductDialog({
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
  const [size, setSize] = useState(product?.size ?? "");
  const [price, setPrice] = useState(product ? String(product.price) : "");
  const queryClient = useQueryClient();
  const [seen, setSeen] = useState<string | null>(null);
  const mode = open ? (product?.id ?? "new") : null;
  if (!mode && seen) setSeen(null);
  if (mode && seen !== mode) {
    setSeen(mode);
    setSize(product?.size ?? "");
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
      const body = { groupId, name, code, unit, size, price: amount };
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
      void queryClient.invalidateQueries({ queryKey: ["products"] });
      void queryClient.invalidateQueries({ queryKey: ["product-groups"] });
      void queryClient.invalidateQueries({ queryKey: ["inventory"] });
      void queryClient.invalidateQueries({ queryKey: ["inventory-summary"] });
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{product ? "Edit product" : "Add product"}</DialogTitle>
          <DialogDescription>
            {product
              ? "Update the category, size, unit or price."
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
          <Field label="Size (optional)" id="product-size">
            <Input
              id="product-size"
              value={size}
              onChange={(event) => setSize(event.target.value)}
              maxLength={40}
              placeholder="e.g. M, 38, Free size"
            />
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

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
