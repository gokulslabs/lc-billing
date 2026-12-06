import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import type { StitchingProduct } from "@/lib/stitching";
import type { FamilyMeasurementInput } from "@/lib/tailoring-workflow";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { useFamilyMeasurements } from "@/hooks/use-family-measurements";
import { useUnsavedWork } from "@/hooks/use-unsaved-work";

type Editor = FamilyMeasurementInput & { id?: string };

export function FamilyMeasurements({ customerId }: { customerId: string }) {
  const profiles = useFamilyMeasurements(customerId);
  const cache = useQueryClient();
  const [editor, setEditor] = useState<Editor | null>(null);
  const [inputError, setInputError] = useState("");
  const products = useQuery({
    queryKey: ["stitching-products"],
    enabled: profiles.data?.available === true,
    queryFn: () => apiFetch<{ products: StitchingProduct[] }>("/api/stitching-orders/products"),
  });
  const endpoint = `/api/customers/${encodeURIComponent(customerId)}/measurement-profiles`;
  useUnsavedWork("family-measurements", editor !== null);

  const save = useMutation({
    mutationFn: (data: Editor) => {
      const { id, ...content } = data;
      return apiFetch(id ? `${endpoint}/${id}` : endpoint, {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(content),
      });
    },
    onSuccess: () => {
      setEditor(null);
      void cache.invalidateQueries({ queryKey: ["family-measurements", customerId] });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`${endpoint}/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ["family-measurements", customerId] });
    },
  });
  const hasEditor = editor !== null;
  const busy = save.isPending || remove.isPending;

  return (
    <section className="space-y-3" aria-label="Family measurement cards">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold">Family measurement cards</h2>
          <p className="text-sm text-muted-foreground">
            Save a card per person and garment. Orders keep their own copy.
          </p>
        </div>
        {profiles.data?.available ? (
          <Button
            type="button"
            variant="outline"
            disabled={busy || hasEditor || !products.data?.products.length}
            onClick={() => {
              save.reset();
              setInputError("");
              setEditor({ personName: "", productId: "", measurements: [] });
            }}
          >
            Add measurement card
          </Button>
        ) : null}
      </div>

      {profiles.isPending ? (
        <p role="status" className="text-sm">
          Loading measurement cards…
        </p>
      ) : null}
      {profiles.data?.available === false ? (
        <p className="text-sm text-muted-foreground">Family cards need the database update.</p>
      ) : null}
      {products.isError ? (
        <p role="alert" className="text-sm text-destructive">
          {products.error.message}
        </p>
      ) : null}
      {profiles.error || remove.error ? (
        <p role="alert" className="text-sm text-destructive">
          {profiles.error?.message ?? remove.error?.message}
        </p>
      ) : null}
      {profiles.data?.available && profiles.data.profiles.length === 0 && !hasEditor ? (
        <p className="text-sm text-muted-foreground">No family measurement cards yet.</p>
      ) : null}
      {editor ? (
        <form
          className="space-y-3 rounded-xl border bg-card p-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (busy) return;
            const measurements = editor.measurements.filter(({ value }) => value.trim());
            if (!measurements.length) {
              setInputError("Enter at least one measurement.");
              return;
            }
            setInputError("");
            save.mutate({ ...editor, measurements });
          }}
        >
          <fieldset className="space-y-3" disabled={busy}>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block space-y-1 text-sm">
                Person's name
                <Input
                  value={editor.personName}
                  maxLength={80}
                  required
                  onChange={(event) => setEditor({ ...editor, personName: event.target.value })}
                />
              </label>
              <div className="space-y-1">
                <Label htmlFor="family-garment">Garment</Label>
                <select
                  id="family-garment"
                  className="block h-9 w-full rounded-md border bg-background px-2"
                  value={editor.productId}
                  required
                  onChange={(event) => {
                    const product = products.data?.products.find(
                      ({ id }) => id === event.target.value,
                    );
                    if (
                      editor.measurements.some(({ value }) => value.trim()) &&
                      !window.confirm(
                        "Changing the garment will clear these draft measurements. Continue?",
                      )
                    )
                      return;
                    setEditor({
                      ...editor,
                      productId: event.target.value,
                      measurements:
                        product?.measurements.map(({ label }) => ({ label, value: "" })) ?? [],
                    });
                  }}
                >
                  <option value="">Choose a garment</option>
                  {products.data?.products.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </div>
            </div>
            {editor.measurements.map(({ label, value }, index) => (
              <div key={index} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
                <Input
                  aria-label={`Measurement ${index + 1} name`}
                  placeholder="Measurement"
                  value={label}
                  maxLength={40}
                  onChange={(event) =>
                    setEditor({
                      ...editor,
                      measurements: editor.measurements.map((item, row) =>
                        row === index ? { ...item, label: event.target.value } : item,
                      ),
                    })
                  }
                />
                <Input
                  aria-label={`Measurement ${index + 1} value`}
                  placeholder="Value"
                  value={value}
                  maxLength={40}
                  onChange={(event) =>
                    setEditor({
                      ...editor,
                      measurements: editor.measurements.map((item, row) =>
                        row === index ? { ...item, value: event.target.value } : item,
                      ),
                    })
                  }
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label={`Remove measurement ${index + 1}`}
                  onClick={() =>
                    setEditor({
                      ...editor,
                      measurements: editor.measurements.filter((_, row) => row !== index),
                    })
                  }
                >
                  Remove
                </Button>
              </div>
            ))}
            {inputError || save.error ? (
              <p role="alert" className="text-sm text-destructive">
                {save.error?.message ?? inputError}
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={!editor.productId || editor.measurements.length >= 40}
                onClick={() =>
                  setEditor({
                    ...editor,
                    measurements: [...editor.measurements, { label: "", value: "" }],
                  })
                }
              >
                Add measurement
              </Button>
              <Button type="submit">Save card</Button>
              <Button type="button" variant="ghost" onClick={() => setEditor(null)}>
                Cancel
              </Button>
            </div>
          </fieldset>
        </form>
      ) : null}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {profiles.data?.profiles.map((profile) => (
          <article key={profile.id} className="min-w-0 space-y-3 rounded-xl border bg-card p-4">
            <div>
              <h3 className="break-words font-medium">{profile.personName}</h3>
              <p className="text-sm text-muted-foreground">
                {products.data?.products.find(({ id }) => id === profile.productId)?.name ??
                  "Garment"}
              </p>
            </div>
            <dl className="grid grid-cols-2 gap-2 text-sm">
              {profile.measurements.map(({ label, value }, index) => (
                <div key={index} className="min-w-0 break-words rounded-md bg-muted p-2">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || hasEditor}
                onClick={() => {
                  save.reset();
                  setInputError("");
                  setEditor(profile);
                }}
              >
                Edit
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy || hasEditor}
                onClick={() => {
                  if (window.confirm(`Remove the measurement card for ${profile.personName}?`))
                    remove.mutate(profile.id);
                }}
              >
                Delete
              </Button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}
