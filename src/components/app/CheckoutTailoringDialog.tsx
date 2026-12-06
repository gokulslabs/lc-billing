import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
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
import { Textarea } from "@/components/ui/textarea";
import { apiFetch } from "@/lib/api";
import { checkoutTailoringSchema, type CheckoutTailoring } from "@/lib/checkout";
import { TAILORING_CATEGORIES, type StitchingProduct } from "@/lib/stitching";
import type { TailorOption } from "@/lib/tailoring-workflow";

export type DraftTailoringJob = {
  id: string;
  garment: string;
  details: CheckoutTailoring;
};

const selectClass = "h-9 w-full rounded-md border bg-background px-2";

export function CheckoutTailoringDialog({
  customer,
  job,
  onSave,
  onClose,
  saving = false,
  submitError,
  description = "The order is saved when the invoice is posted.",
}: {
  customer: string;
  job: DraftTailoringJob | null;
  onSave: (job: DraftTailoringJob) => void;
  onClose: () => void;
  saving?: boolean;
  submitError?: string | undefined;
  description?: string;
}) {
  const products = useQuery({
    queryKey: ["stitching-products"],
    queryFn: () => apiFetch<{ products: StitchingProduct[] }>("/api/stitching-orders/products"),
  });
  const tailors = useQuery({
    queryKey: ["tailor-options"],
    queryFn: () => apiFetch<{ tailors: TailorOption[] }>("/api/stitching-orders/tailors"),
  });
  const saved = job?.details;
  const [productId, setProductId] = useState(saved?.productId ?? "");
  const [tailorId, setTailorId] = useState(saved?.tailorId ?? "");
  const [measurements, setMeasurements] = useState(
    new Map(saved?.measurements.map(({ label, value }) => [label.trim().toUpperCase(), value])),
  );
  const [error, setError] = useState("");
  const garment = products.data?.products.find(({ id }) => id === productId);
  const configuredLabels = new Set(
    garment?.measurements.map(({ label }) => label.trim().toUpperCase()),
  );

  function chooseGarment(next: string) {
    if (next === productId) return;
    if (
      [...measurements.values()].some((value) => value.trim()) &&
      !window.confirm(
        "Changing the stitching type will clear the measurements entered here. Continue?",
      )
    )
      return;
    setProductId(next);
    setMeasurements(new Map());
    setError("");
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{job ? "Edit tailoring job" : "New tailoring order"}</DialogTitle>
          <DialogDescription>
            {customer} · {description}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (saving) return;
            if (!garment) {
              setError("Choose a stitching type.");
              return;
            }
            const fields = new FormData(event.currentTarget);
            const value = (field: string) => String(fields.get(field) ?? "").trim();
            const parsed = checkoutTailoringSchema.safeParse({
              ...saved,
              productId,
              bagNo: saved?.bagNo ?? "",
              wearer: value("wearer"),
              category: value("category"),
              design: value("design"),
              tailorId: tailorId || null,
              deliveryOn: value("deliveryOn"),
              amount: Number(value("amount")),
              size: value("size"),
              notes: value("notes"),
              otherMeasurements: value("otherMeasurements"),
              measurements: [...new Set([...configuredLabels, ...measurements.keys()])]
                .map((label) => ({ label, value: measurements.get(label) ?? "" }))
                .filter(({ value }) => value.trim()),
            });
            if (!parsed.success) {
              setError(parsed.error.issues[0]?.message ?? "Check the tailoring details.");
              return;
            }
            setError("");
            onSave({
              id: job?.id ?? crypto.randomUUID(),
              garment: garment.name,
              details: parsed.data,
            });
          }}
        >
          <fieldset disabled={saving} className="min-w-0 space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                Stitching for (optional)
                <Input name="wearer" maxLength={80} defaultValue={saved?.wearer ?? ""} />
              </label>
              <label className="space-y-1 text-sm">
                <span id="checkout-tailor-category">Category</span>
                <select
                  aria-labelledby="checkout-tailor-category"
                  name="category"
                  className={selectClass}
                  defaultValue={saved?.category ?? "Women"}
                >
                  {TAILORING_CATEGORIES.map((category) => (
                    <option key={category}>{category}</option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-sm">
                <span id="checkout-tailor-garment">Stitching type</span>
                <select
                  aria-labelledby="checkout-tailor-garment"
                  className={selectClass}
                  required
                  value={productId}
                  disabled={products.isPending || products.isError}
                  onChange={(event) => chooseGarment(event.target.value)}
                >
                  <option value="">
                    {products.isPending ? "Loading…" : "Choose stitching type"}
                  </option>
                  {products.data?.products.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-sm">
                Design / details (optional)
                <Input name="design" maxLength={160} defaultValue={saved?.design ?? ""} />
              </label>
            </div>
            {products.isError && (
              <p role="alert" className="text-sm text-destructive">
                Could not load stitching types.
              </p>
            )}
            {garment && (
              <fieldset className="space-y-2 rounded-lg border p-3">
                <legend className="px-1 text-sm font-medium">{garment.name} measurements</legend>
                <div className="grid gap-3 sm:grid-cols-2">
                  {garment.measurements.map(({ id, label }) => {
                    const key = label.trim().toUpperCase();
                    return (
                      <label className="space-y-1 text-sm" key={id}>
                        {label}
                        <Input
                          value={measurements.get(key) ?? ""}
                          maxLength={40}
                          onChange={(event) => {
                            const value = event.target.value;
                            setMeasurements((previous) => new Map(previous).set(key, value));
                          }}
                        />
                      </label>
                    );
                  })}
                  {[...measurements]
                    .filter(([label]) => !configuredLabels.has(label))
                    .map(([label, value]) => (
                      <label className="space-y-1 text-sm" key={label}>
                        {label}
                        <Input
                          value={value}
                          maxLength={40}
                          onChange={(event) => {
                            const next = event.target.value;
                            setMeasurements((previous) => new Map(previous).set(label, next));
                          }}
                        />
                      </label>
                    ))}
                </div>
                <label className="block space-y-1 text-sm">
                  Other measurements (optional)
                  <Textarea
                    name="otherMeasurements"
                    maxLength={1000}
                    defaultValue={saved?.otherMeasurements ?? ""}
                  />
                </label>
              </fieldset>
            )}
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="space-y-1 text-sm">
                <span id="checkout-tailor-assignment">Assign tailor</span>
                <select
                  aria-labelledby="checkout-tailor-assignment"
                  className={selectClass}
                  value={tailorId}
                  onChange={(event) => setTailorId(event.target.value)}
                >
                  <option value="">Unassigned</option>
                  {tailorId && !tailors.data?.tailors.some(({ id }) => id === tailorId) && (
                    <option value={tailorId}>Previously selected tailor</option>
                  )}
                  {tailors.data?.tailors.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-sm">
                Due date
                <Input
                  name="deliveryOn"
                  type="date"
                  required
                  defaultValue={saved?.deliveryOn ?? ""}
                />
              </label>
              <label className="space-y-1 text-sm">
                Stitching charge ₹ (optional)
                <Input
                  name="amount"
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.01"
                  defaultValue={saved?.amount ?? ""}
                />
              </label>
              <label className="space-y-1 text-sm">
                Size (optional)
                <Input name="size" maxLength={40} defaultValue={saved?.size ?? ""} />
              </label>
            </div>
            {tailors.isError && (
              <p role="status" className="text-sm text-muted-foreground">
                Could not load tailors. The job can be left unassigned.
              </p>
            )}
            <label className="block space-y-1 text-sm">
              Notes (optional)
              <Textarea name="notes" maxLength={1000} defaultValue={saved?.notes ?? ""} />
            </label>
          </fieldset>
          {(error || submitError) && (
            <p role="alert" className="text-sm text-destructive">
              {error || submitError}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" type="button" onClick={onClose} disabled={saving}>
              Cancel
            </Button>
            <Button type="submit" disabled={!garment || saving}>
              {saving ? "Saving…" : job ? "Update on invoice" : "Add to invoice"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
