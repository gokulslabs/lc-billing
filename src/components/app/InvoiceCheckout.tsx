import { useDeferredValue, useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { apiFetch } from "@/lib/api";
import {
  CHECKOUT_PAYMENT_MODES,
  checkoutSchema,
  checkoutTailoringSchema,
  type Checkout,
} from "@/lib/checkout";
import {
  CheckoutTailoringDialog,
  type DraftTailoringJob,
} from "@/components/app/CheckoutTailoringDialog";
import { isUnrecordedName, type Customer, type CustomerHistory } from "@/lib/customers";
import { quantityForUnit } from "@/lib/inventory";
import { formatRupees } from "@/lib/products";
import { lineAmount, paymentModeLabel } from "@/lib/sales";
import type { BillableStitching } from "@/lib/tailoring-workflow";
import { useAuth } from "@/hooks/use-auth";
import { useUnsavedWork } from "@/hooks/use-unsaved-work";
import { useDebouncedValue } from "@/hooks/use-debounced-value";

const checkoutItem = z.object({
  inventoryNo: z.string(),
  productId: z.string().uuid(),
  productName: z.string(),
  unit: z.enum(["NO", "MT"]),
  quantity: z.number().positive(),
  rate: z.number().nonnegative(),
});
const draftSchema = z.object({
  key: z.string().uuid(),
  customer: checkoutSchema.shape.customer.nullable(),
  customerLabel: z.string(),
  customerSearchPending: z.boolean().optional(),
  items: z.array(checkoutItem).max(100),
  tailoring: z
    .array(
      z.object({
        id: z.string().uuid(),
        orderNo: z.string(),
        garment: z.string(),
        amount: z.number().positive(),
      }),
    )
    .max(100)
    .default([]),
  newTailoring: z
    .array(
      z.object({
        id: z.string().uuid(),
        garment: z.string(),
        details: checkoutTailoringSchema,
      }),
    )
    .max(100)
    .default([]),
  discountKind: z.enum(["flat", "percent"]),
  discount: z.string(),
  paymentMode: z.enum([...CHECKOUT_PAYMENT_MODES, "DUE"]),
  received: z.string().nullable(),
});
type Draft = z.infer<typeof draftSchema>;
type Stock = Omit<z.infer<typeof checkoutItem>, "quantity"> & {
  available: number;
  status: string;
};
const WALK_IN = { kind: "walk-in" } as const;
const WALK_IN_LABEL = "Walk-in customer";
const panelClass = "min-w-0 space-y-4 rounded-xl border bg-card p-4";

function lookupStock(inventoryNo: string) {
  return apiFetch<{ preview: Stock }>(
    `/api/invoices/preview?inventoryNo=${encodeURIComponent(inventoryNo)}`,
  );
}

function newDraft(): Draft {
  return {
    key: crypto.randomUUID(),
    customer: null,
    customerLabel: "",
    customerSearchPending: false,
    items: [],
    tailoring: [],
    newTailoring: [],
    discountKind: "percent",
    discount: "",
    paymentMode: "CASH",
    received: null,
  };
}

function restoreDraft(storageKey: string) {
  try {
    const saved = draftSchema.safeParse(JSON.parse(localStorage.getItem(storageKey) ?? "null"));
    if (saved.success) {
      const restored = saved.data;
      return {
        ...restored,
        // Drafts saved before walk-in became the default may have had an unfinished search.
        customerSearchPending:
          restored.customerSearchPending ?? (!restored.customer && restored.items.length > 0),
      };
    }
  } catch {
    // A missing or unreadable local draft can be replaced by a new one.
  }
  return newDraft();
}

type Props = {
  onCreated: (id: string) => void;
  onBack: () => void;
  customerId: string | null;
  stitchingNo: string | null;
};

export function InvoiceCheckout(props: Props) {
  const { user } = useAuth();
  return user ? (
    <CheckoutForm key={user.id} storageKey={`lc-checkout:${user.id}`} {...props} />
  ) : null;
}

function CheckoutForm({
  storageKey,
  onCreated,
  onBack,
  customerId,
  stitchingNo,
}: Props & { storageKey: string }) {
  const [draft, setDraft] = useState(() => restoreDraft(storageKey));
  const [storageProblem, setStorageProblem] = useState(false);
  const [search, setSearch] = useState("");
  const [stitchSearch, setStitchSearch] = useState(stitchingNo ?? "");
  const [showTailoring, setShowTailoring] = useState(Boolean(stitchingNo));
  const [tailoringEditor, setTailoringEditor] = useState<DraftTailoringJob | "new" | null>(null);
  const [inventoryNo, setInventoryNo] = useState("");
  const [quantity, setQuantity] = useState("1");
  const [lookingUp, setLookingUp] = useState(false);
  const adding = useRef(false);
  const addScannedStockRef = useRef<(stock: Stock) => void>(() => {});
  const autoAddedInventoryNo = useRef("");
  const [scanUndo, setScanUndo] = useState<{
    inventoryNo: string;
    previousQuantity: number | null;
  } | null>(null);
  const [itemError, setItemError] = useState("");
  const [validation, setValidation] = useState("");
  const inventoryInput = useRef<HTMLInputElement>(null);
  const submitting = useRef(false);
  const client = useQueryClient();

  function persist(value: Draft | null) {
    try {
      if (value) localStorage.setItem(storageKey, JSON.stringify(value));
      else localStorage.removeItem(storageKey);
      setStorageProblem(false);
    } catch {
      setStorageProblem(true);
    }
  }

  function update(updateDraft: (current: Draft) => Draft) {
    const next = updateDraft({
      ...draft,
      customer: readyCustomer,
      customerLabel: customerLabel ?? "",
    });
    setDraft(next);
    persist(next);
    setValidation("");
    confirm.reset();
  }

  useUnsavedWork(
    "checkout",
    storageProblem || Boolean(inventoryNo.trim()) || tailoringEditor !== null,
  );
  const query = useDebouncedValue(search.trim());
  // Scanned inventory codes remain immediate; do not debounce barcode lookups.
  const code = useDebouncedValue(inventoryNo.trim(), 120);
  const matches = useQuery({
    queryKey: ["customers", "checkout", query],
    enabled: Boolean(query),
    queryFn: () =>
      apiFetch<{ customers: Customer[]; total: number }>(
        `/api/customers?q=${encodeURIComponent(query)}&picker=1`,
      ),
  });
  const historyCustomerId = draft.customer?.kind === "existing" ? draft.customer.id : customerId;
  const suggested = useQuery({
    queryKey: ["customer-history", historyCustomerId, 1, 1],
    enabled: Boolean(historyCustomerId),
    queryFn: () =>
      apiFetch<CustomerHistory>(
        `/api/customers/${historyCustomerId}/history?billsPage=1&ordersPage=1`,
      ),
  });
  const stockQuery = useQuery({
    queryKey: ["checkout-stock", code],
    enabled: Boolean(code),
    queryFn: () => lookupStock(code),
    retry: false,
    staleTime: 0,
  });
  const stock =
    inventoryNo.trim() === code && !stockQuery.isError ? stockQuery.data?.preview : undefined;

  const productSubtotal = roundMoney(
    draft.items.reduce((sum, item) => sum + lineAmount(item.quantity, item.rate), 0),
  );
  const tailoringSubtotal = roundMoney(
    draft.tailoring.reduce((sum, order) => sum + order.amount, 0) +
      draft.newTailoring.reduce((sum, job) => sum + job.details.amount, 0),
  );
  const tailoringCount = draft.tailoring.length + draft.newTailoring.length;
  const itemCount = draft.items.length + tailoringCount;
  const dueDates = [...new Set(draft.newTailoring.map(({ details }) => details.deliveryOn))].sort();
  const gross = roundMoney(productSubtotal + tailoringSubtotal);
  const discountInput = Number(draft.discount);
  const discount = roundMoney(
    draft.discountKind === "percent" ? (gross * discountInput) / 100 : discountInput,
  );
  const total = roundMoney(gross - discount);
  const received =
    draft.paymentMode === "DUE" ? 0 : draft.received === null ? total : Number(draft.received);
  const readyCustomer =
    draft.customer ??
    (suggested.data?.customer && !isUnrecordedName(suggested.data.customer.name)
      ? { kind: "existing" as const, id: suggested.data.customer.id }
      : null);
  const customerLabel =
    draft.customerLabel ||
    (draft.customer?.kind === "new"
      ? draft.customer.name.trim()
      : readyCustomer
        ? suggested.data?.customer.name
        : "");

  const defaultWalkIn =
    !readyCustomer &&
    !draft.customerSearchPending &&
    !customerId &&
    !stitchingNo &&
    !draft.tailoring.length;
  const invoiceCustomer = draft.customerSearchPending
    ? null
    : (readyCustomer ?? (defaultWalkIn ? WALK_IN : null));

  const invoiceCustomerLabel = invoiceCustomer
    ? invoiceCustomer.kind === "walk-in"
      ? WALK_IN_LABEL
      : customerLabel || "New customer"
    : "Choose a customer";

  const billableCustomer = readyCustomer?.kind === "existing" ? readyCustomer.id : "";
  const tailoringQuery = useDeferredValue(stitchSearch.trim());
  const unbilled = useQuery({
    queryKey: ["billable-stitching", billableCustomer, tailoringQuery],
    enabled: showTailoring && Boolean(billableCustomer),
    queryFn: () =>
      apiFetch<{ available: boolean; orders: BillableStitching[] }>(
        `/api/stitching-orders/billable?${new URLSearchParams({ customerId: billableCustomer, q: tailoringQuery })}`,
      ),
  });

  function chooseCustomer(customer: NonNullable<Draft["customer"]>, label: string) {
    const same =
      (customer.kind === "existing" && customer.id === billableCustomer) ||
      (customer.kind === "walk-in" && (draft.customer?.kind === "walk-in" || defaultWalkIn));
    if (
      !same &&
      tailoringCount > 0 &&
      !window.confirm("Remove the tailoring orders from this invoice and change the customer?")
    )
      return false;
    update((current) => ({
      ...current,
      customer,
      customerLabel: label,
      customerSearchPending: false,
      tailoring: same ? current.tailoring : [],
      newTailoring: same ? current.newTailoring : [],
    }));
    setSearch("");
    return true;
  }

  const confirm = useMutation({
    mutationFn: (body: Checkout) =>
      apiFetch<{ invoiceId: string }>("/api/invoices/checkout", {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: ({ invoiceId }) => {
      persist(null);
      for (const key of [
        "invoices",
        "invoice-items",
        "inventory",
        "checkout-stock",
        "customers",
        "customer-history",
        "reports",
        "report-analytics",
        "store-overview",
        "dashboard",
        "billable-stitching",
        "stitching-billing",
        "stitching-orders",
        "stitching-board",
        "advanced-analytics",
        "customer-measurement-cards",
      ]) {
        void client.invalidateQueries({ queryKey: [key] });
      }
      onCreated(invoiceId);
    },
    onSettled: () => {
      submitting.current = false;
    },
  });

  async function addScannedItem() {
    const scanned = inventoryNo.trim();
    if (!scanned || adding.current) return;
    adding.current = true;
    setLookingUp(true);
    setItemError("");
    setScanUndo(null);
    try {
      const result = await client.fetchQuery({
        queryKey: ["checkout-stock", scanned],
        queryFn: () => lookupStock(scanned),
        retry: false,
      });
      addScannedStock(result.preview);
    } catch (error) {
      setItemError(error instanceof Error ? error.message : "Could not find the item.");
    } finally {
      adding.current = false;
      setLookingUp(false);
      requestAnimationFrame(() => inventoryInput.current?.focus());
    }
  }

  function addScannedStock(stock: Stock) {
    setScanUndo(null);
    const previousQuantity =
      draft.items.find((item) => item.inventoryNo === stock.inventoryNo)?.quantity ?? null;
    if (addItem(stock)) setScanUndo({ inventoryNo: stock.inventoryNo, previousQuantity });
  }
  addScannedStockRef.current = addScannedStock;

  function undoScannedItem() {
    if (!scanUndo) return;
    update((current) => ({
      ...current,
      items:
        scanUndo.previousQuantity === null
          ? current.items.filter((item) => item.inventoryNo !== scanUndo.inventoryNo)
          : current.items.map((item) =>
              item.inventoryNo === scanUndo.inventoryNo
                ? { ...item, quantity: scanUndo.previousQuantity! }
                : item,
            ),
    }));
    setScanUndo(null);
    requestAnimationFrame(() => inventoryInput.current?.focus());
  }

  function addItem(stock: Stock): boolean {
    if (stock.status !== "available" || stock.available <= 0) {
      setItemError("This inventory number has no available stock.");
      return false;
    }
    const value = Number(quantity);
    const existing = draft.items.find((item) => item.inventoryNo === stock.inventoryNo);
    const combined = Math.round(((existing?.quantity ?? 0) + value) * 1000) / 1000;
    const problem = quantityForUnit(stock.unit, value);
    if (!Number.isFinite(value) || value <= 0 || problem || combined > stock.available) {
      setItemError(problem ?? "Enter a quantity within the available stock.");
      return false;
    }
    if (existing && (existing.rate !== stock.rate || existing.productId !== stock.productId)) {
      setItemError("The product or rate changed. Remove the earlier line before scanning again.");
      return false;
    }
    if (!existing && itemCount >= 100) {
      setItemError("Use at most 100 items per invoice.");
      return false;
    }
    const item = {
      inventoryNo: stock.inventoryNo,
      productId: stock.productId,
      productName: stock.productName,
      unit: stock.unit,
      rate: stock.rate,
      quantity: combined,
    };
    update((prior) => ({
      ...prior,
      items: existing
        ? prior.items.map((line) => (line.inventoryNo === item.inventoryNo ? item : line))
        : [...prior.items, item],
    }));
    setInventoryNo("");
    setQuantity("1");
    setItemError("");
    return true;
  }
  useEffect(() => {
    const scanned = inventoryNo.trim();
    if (
      !scanned ||
      !stock ||
      stock.unit !== "NO" ||
      lookingUp ||
      adding.current ||
      autoAddedInventoryNo.current === scanned
    ) {
      return;
    }

    // Piece barcodes imply one item; metre goods still need a measured quantity.
    autoAddedInventoryNo.current = scanned;
    addScannedStockRef.current(stock);
    requestAnimationFrame(() => inventoryInput.current?.focus());
  }, [inventoryNo, lookingUp, stock]);

  function submit() {
    if (submitting.current) return;
    if (inventoryNo.trim()) {
      setValidation(
        "Add the scanned item or clear the inventory number before creating the invoice.",
      );
      return;
    }
    if (
      discountInput < 0 ||
      (draft.discountKind === "percent" && discountInput > 100) ||
      discount > gross
    ) {
      setValidation("Check the invoice discount.");
      return;
    }
    if (!invoiceCustomer) {
      setValidation("Choose a customer card or select Walk-in.");
      return;
    }
    const parsed = checkoutSchema.safeParse({
      customer: invoiceCustomer,
      lines: draft.items,
      tailoring: draft.tailoring.map(({ id, amount }) => ({ orderId: id, rate: amount })),
      ...(draft.newTailoring.length
        ? { newTailoring: draft.newTailoring.map(({ details }) => details) }
        : {}),
      discount,
      total,
      received,
      paymentMode: draft.paymentMode,
      idempotencyKey: draft.key,
    });
    if (!parsed.success) {
      setValidation(parsed.error.issues[0]?.message ?? "Check the invoice.");
      return;
    }
    submitting.current = true;
    persist({
      ...draft,
      customer: invoiceCustomer,
      customerLabel: invoiceCustomer.kind === "walk-in" ? WALK_IN_LABEL : (customerLabel ?? ""),
    });
    setValidation("");
    confirm.mutate(parsed.data);
  }

  const pending = confirm.isPending;
  const newCustomer = draft.customer?.kind === "new" ? draft.customer : null;
  return (
    <main className="mx-auto w-full min-w-0 max-w-[100rem] space-y-5 p-4 md:p-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-semibold">New invoice</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Stock changes when you create the invoice.
          </p>
        </div>
        <Button type="button" variant="outline" onClick={onBack} disabled={pending}>
          Bill list
        </Button>
      </header>
      {storageProblem ? (
        <p role="alert" className="text-sm text-destructive">
          This browser could not save the draft. Keep this page open.
        </p>
      ) : null}
      <fieldset
        disabled={pending || lookingUp}
        className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_22rem]"
      >
        <div className="min-w-0 space-y-4">
          <section className={panelClass}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold">Customer</h2>
              {invoiceCustomer ? (
                <span className="text-sm font-medium">{invoiceCustomerLabel}</span>
              ) : null}
            </div>
            {invoiceCustomer?.kind === "existing" ? (
              <div
                role="status"
                className="rounded-lg border bg-muted/30 px-3 py-2 text-sm"
                aria-label="Selected customer card"
              >
                <p className="font-medium">Selected customer card</p>
                <p>{invoiceCustomerLabel}</p>
                {suggested.data?.customer.id === invoiceCustomer.id ? (
                  <p className="text-xs text-muted-foreground">
                    {[
                      suggested.data.customer.phone,
                      suggested.data.customer.bookNo && `Book ${suggested.data.customer.bookNo}`,
                      suggested.data.customer.address,
                    ]
                      .filter(Boolean)
                      .join(" · ") || "No phone, book number, or address on this card"}
                  </p>
                ) : suggested.isError ? (
                  <p className="text-xs text-muted-foreground">
                    Card selected; details could not be loaded.
                  </p>
                ) : (
                  <p className="text-xs text-muted-foreground">Loading this card’s details…</p>
                )}
              </div>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                variant={invoiceCustomer?.kind === "walk-in" ? "secondary" : "outline"}
                onClick={() => chooseCustomer(WALK_IN, WALK_IN_LABEL)}
              >
                Walk-in
              </Button>
              <Button
                type="button"
                variant={newCustomer ? "secondary" : "outline"}
                onClick={() =>
                  chooseCustomer({ kind: "new", name: "", phone: "", address: "" }, "")
                }
              >
                Add separate customer card
              </Button>
            </div>
            {suggested.data &&
            suggested.data.customer.id !== billableCustomer &&
            !isUnrecordedName(suggested.data.customer.name) ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  const linked = suggested.data.customer;
                  chooseCustomer({ kind: "existing", id: linked.id }, linked.name);
                }}
              >
                Use linked customer · {suggested.data.customer.name}
              </Button>
            ) : null}
            {newCustomer ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="space-y-1 text-sm">
                  Customer name
                  <Input
                    value={newCustomer.name}
                    maxLength={120}
                    onChange={(e) =>
                      update((current) => ({
                        ...current,
                        customer: { ...newCustomer, name: e.target.value },
                      }))
                    }
                  />
                </label>
                <label className="space-y-1 text-sm">
                  Phone (optional)
                  <Input
                    value={newCustomer.phone}
                    maxLength={20}
                    type="tel"
                    onChange={(e) =>
                      update((current) => ({
                        ...current,
                        customer: { ...newCustomer, phone: e.target.value },
                      }))
                    }
                  />
                </label>
                <label className="space-y-1 text-sm sm:col-span-2">
                  Address (optional)
                  <Input
                    value={newCustomer.address}
                    maxLength={300}
                    onChange={(e) =>
                      update((current) => ({
                        ...current,
                        customer: { ...newCustomer, address: e.target.value },
                      }))
                    }
                  />
                </label>
              </div>
            ) : null}
            <div className="space-y-1">
              <Label htmlFor="checkout-customer">Find a customer</Label>
              <Input
                id="checkout-customer"
                value={search}
                placeholder="Name, phone, or book no."
                onChange={(e) => {
                  const value = e.target.value;
                  setSearch(value);
                  update((current) => ({
                    ...current,
                    customerSearchPending: Boolean(value.trim()),
                  }));
                }}
              />
              <p className="text-xs text-muted-foreground">
                {draft.customerSearchPending
                  ? "Choose the right customer card to use it on the invoice."
                  : "Leave the customer blank for a walk-in sale."}
              </p>
            </div>
            {customerId && suggested.isError ? (
              <p role="alert" className="text-sm text-destructive">
                Could not load the linked customer card. Use search to choose it.
              </p>
            ) : null}
            {query && matches.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {matches.error.message}
              </p>
            ) : null}
            {query && query === search.trim() && matches.data ? (
              <ul className="max-h-52 space-y-1 overflow-auto">
                {matches.data.customers
                  .filter((customer) => !isUnrecordedName(customer.name))
                  .map((customer) => (
                    <li key={customer.id}>
                      <Button
                        type="button"
                        variant="ghost"
                        className="h-auto w-full justify-start whitespace-normal text-left"
                        onClick={() => {
                          if (!chooseCustomer({ kind: "existing", id: customer.id }, customer.name))
                            return;
                          inventoryInput.current?.focus();
                        }}
                      >
                        {[
                          customer.name,
                          customer.phone,
                          customer.bookNo && `Book ${customer.bookNo}`,
                          customer.address,
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </Button>
                    </li>
                  ))}
                {matches.data.total === 0 ? (
                  <li className="text-sm text-muted-foreground">No matching customers.</li>
                ) : null}
                {matches.data.total > matches.data.customers.length ? (
                  <li className="text-sm text-muted-foreground">
                    Refine the search to see a specific card.
                  </li>
                ) : null}
              </ul>
            ) : null}
          </section>

          <section className={panelClass}>
            <h2 className="font-semibold">Items</h2>
            <form
              className="grid items-end gap-3 sm:grid-cols-[minmax(0,2fr)_1fr_1fr_auto]"
              onSubmit={(event) => {
                event.preventDefault();
                void addScannedItem();
              }}
            >
              <label className="space-y-1 text-sm">
                Inventory number
                <Input
                  ref={inventoryInput}
                  value={inventoryNo}
                  placeholder="Scan or type"
                  maxLength={40}
                  onChange={(e) => {
                    autoAddedInventoryNo.current = "";
                    setInventoryNo(e.target.value);
                    setItemError("");
                  }}
                />
              </label>
              <label className="space-y-1 text-sm">
                {stock?.unit === "MT" ? "Metres" : "Quantity"}
                <Input
                  value={quantity}
                  inputMode="decimal"
                  onChange={(e) => setQuantity(e.target.value)}
                />
              </label>
              <label className="space-y-1 text-sm">
                Rate
                <Input aria-label="Rate" value={stock ? formatRupees(stock.rate) : ""} readOnly />
              </label>
              <Button type="submit" disabled={!inventoryNo.trim() || lookingUp}>
                {lookingUp ? "Adding…" : "Add item"}
              </Button>
            </form>
            {scanUndo ? (
              <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
                Added {scanUndo.inventoryNo}.
                <Button
                  type="button"
                  variant="link"
                  className="h-auto p-0"
                  onClick={undoScannedItem}
                >
                  Undo
                </Button>
              </p>
            ) : null}
            {stock ? (
              <p className="text-sm text-muted-foreground">
                {stock.productName} · {stock.available} {stock.unit === "MT" ? "m" : "pieces"}{" "}
                available
              </p>
            ) : null}
            {!itemError && code && code === inventoryNo.trim() && stockQuery.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {stockQuery.error.message}
              </p>
            ) : null}
            {itemError ? (
              <p role="alert" className="text-sm text-destructive">
                {itemError}
              </p>
            ) : null}
            {draft.items.length ? (
              <ul className="divide-y border-t">
                {draft.items.map((item) => (
                  <li
                    key={item.inventoryNo}
                    className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                  >
                    <div>
                      <p className="font-medium">{item.productName}</p>
                      <p className="text-xs text-muted-foreground">
                        {item.inventoryNo} · {item.quantity} {item.unit === "MT" ? "m" : "pcs"} ×{" "}
                        {formatRupees(item.rate)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-medium tabular-nums">
                        {formatRupees(lineAmount(item.quantity, item.rate))}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-label={`Remove ${item.inventoryNo}`}
                        onClick={() =>
                          update((current) => ({
                            ...current,
                            items: current.items.filter(
                              (line) => line.inventoryNo !== item.inventoryNo,
                            ),
                          }))
                        }
                      >
                        Remove
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : tailoringCount ? null : (
              <p className="text-sm text-muted-foreground">No items added yet.</p>
            )}
            <div className="border-t pt-3 space-y-3">
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setTailoringEditor("new")}
                  disabled={!invoiceCustomer || itemCount >= 100}
                >
                  New tailoring order
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  aria-expanded={showTailoring}
                  onClick={() => setShowTailoring(!showTailoring)}
                >
                  {showTailoring ? "Close tailoring lookup" : "Add tailoring order"}
                </Button>
              </div>
              {showTailoring ? (
                !billableCustomer ? (
                  <p className="text-sm text-muted-foreground">
                    Choose the customer on the tailoring order first.
                  </p>
                ) : (
                  <div className="space-y-2">
                    <label className="block space-y-1 text-sm">
                      Find an unbilled tailoring order
                      <Input
                        value={stitchSearch}
                        onChange={(event) => setStitchSearch(event.target.value)}
                        placeholder="Order number"
                      />
                    </label>
                    {unbilled.isPending ? (
                      <p role="status" className="text-sm">
                        Looking up tailoring orders…
                      </p>
                    ) : null}
                    {unbilled.error ? (
                      <p role="alert" className="text-sm text-destructive">
                        {unbilled.error.message}
                      </p>
                    ) : null}
                    {unbilled.data?.available === false ? (
                      <p className="text-sm text-muted-foreground">
                        Tailoring billing needs the database update.
                      </p>
                    ) : null}
                    {unbilled.data?.available && !unbilled.data.orders.length ? (
                      <p className="text-sm text-muted-foreground">
                        No billable orders match this search.
                      </p>
                    ) : null}
                    <ul className="max-h-48 divide-y overflow-auto">
                      {unbilled.data?.orders.map((order) => {
                        const added = draft.tailoring.some(({ id }) => id === order.id);
                        return (
                          <li
                            key={order.id}
                            className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                          >
                            <span>
                              {order.orderNo} · {order.garment} · {formatRupees(order.amount)}
                            </span>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              disabled={added || itemCount >= 100}
                              onClick={() =>
                                update((current) => ({
                                  ...current,
                                  tailoring: [...current.tailoring, order],
                                }))
                              }
                            >
                              {added ? "Added" : "Add to invoice"}
                            </Button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )
              ) : null}
              {draft.newTailoring.length > 0 && (
                <ul className="divide-y" aria-label="New tailoring jobs">
                  {draft.newTailoring.map((job) => (
                    <li
                      key={job.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                    >
                      <span>
                        Stitching · {job.garment}
                        {job.details.wearer ? ` · ${job.details.wearer}` : ""}
                        <span className="block text-xs text-muted-foreground">
                          Due {job.details.deliveryOn}
                        </span>
                      </span>
                      <span className="flex items-center gap-2">
                        {formatRupees(job.details.amount)}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          disabled={!invoiceCustomer}
                          onClick={() => setTailoringEditor(job)}
                        >
                          Edit
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            update((current) => ({
                              ...current,
                              newTailoring: current.newTailoring.filter(({ id }) => id !== job.id),
                            }))
                          }
                        >
                          Remove
                        </Button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {draft.tailoring.length ? (
                <ul className="divide-y">
                  {draft.tailoring.map((order) => (
                    <li
                      key={order.id}
                      className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm"
                    >
                      <span>
                        {order.orderNo} · Stitching · {order.garment}
                      </span>
                      <span className="flex items-center gap-2">
                        {formatRupees(order.amount)}
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          aria-label={`Remove tailoring order ${order.orderNo}`}
                          onClick={() =>
                            update((current) => ({
                              ...current,
                              tailoring: current.tailoring.filter(({ id }) => id !== order.id),
                            }))
                          }
                        >
                          Remove
                        </Button>
                      </span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          </section>
        </div>

        <aside className={panelClass} aria-label="Invoice summary">
          <h2 className="font-semibold">Summary</h2>
          <dl className="space-y-2 text-sm">
            <div className="flex justify-between gap-2">
              <dt>Customer</dt>
              <dd className="min-w-0 text-right break-words">{invoiceCustomerLabel}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt>Items</dt>
              <dd>{itemCount}</dd>
            </div>
            {tailoringCount > 0 && (
              <>
                <div className="flex justify-between gap-2">
                  <dt>Products</dt>
                  <dd>{formatRupees(productSubtotal)}</dd>
                </div>
                <div className="flex justify-between gap-2">
                  <dt>Stitching</dt>
                  <dd>{formatRupees(tailoringSubtotal)}</dd>
                </div>
                {dueDates.length > 0 && (
                  <div className="flex justify-between gap-2">
                    <dt>{dueDates.length > 1 ? "Earliest stitching due" : "Stitching ready by"}</dt>
                    <dd>{dueDates[0]?.split("-").reverse().join("-")}</dd>
                  </div>
                )}
              </>
            )}
            <div className="flex justify-between gap-2">
              <dt>Subtotal</dt>
              <dd>{formatRupees(gross)}</dd>
            </div>
          </dl>
          <div className="space-y-2">
            <Label htmlFor="checkout-discount">Discount</Label>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant={draft.discountKind === "flat" ? "secondary" : "outline"}
                aria-pressed={draft.discountKind === "flat"}
                onClick={() =>
                  update((current) => ({ ...current, discountKind: "flat", discount: "" }))
                }
              >
                ₹ Flat
              </Button>
              <Button
                type="button"
                size="sm"
                variant={draft.discountKind === "percent" ? "secondary" : "outline"}
                aria-pressed={draft.discountKind === "percent"}
                onClick={() =>
                  update((current) => ({ ...current, discountKind: "percent", discount: "" }))
                }
              >
                % Off
              </Button>
              <Input
                id="checkout-discount"
                value={draft.discount}
                inputMode="decimal"
                onChange={(e) => update((current) => ({ ...current, discount: e.target.value }))}
              />
            </div>
          </div>
          <div className="flex justify-between gap-2 border-t pt-3 font-semibold">
            <span>Total</span>
            <span>{formatRupees(Math.max(0, total))}</span>
          </div>
          <fieldset className="grid grid-cols-2 gap-2">
            <legend className="mb-2 text-sm font-medium">Payment method</legend>
            {([...CHECKOUT_PAYMENT_MODES, "DUE"] as const).map((mode) => (
              <Button
                type="button"
                size="sm"
                key={mode}
                aria-pressed={draft.paymentMode === mode}
                variant={mode === draft.paymentMode ? "secondary" : "outline"}
                onClick={() =>
                  update((current) => ({ ...current, paymentMode: mode, received: null }))
                }
              >
                {mode === "DUE"
                  ? "Pay later"
                  : mode === "IMPS/NEFT"
                    ? "Bank transfer"
                    : paymentModeLabel(mode)}
              </Button>
            ))}
          </fieldset>
          {draft.paymentMode !== "DUE" ? (
            <label className="block space-y-1 text-sm">
              Amount received
              <Input
                inputMode="decimal"
                value={draft.received ?? String(Math.max(0, total))}
                onChange={(e) => update((current) => ({ ...current, received: e.target.value }))}
              />
            </label>
          ) : null}
          <div className="flex justify-between gap-2 text-sm">
            <span>Balance due</span>
            <span>{formatRupees(Math.max(0, roundMoney(total - received)))}</span>
          </div>
          {validation || confirm.error ? (
            <p role="alert" className="text-sm text-destructive">
              {validation || confirm.error?.message}
            </p>
          ) : null}
          <Button
            type="button"
            className="w-full"
            disabled={pending || itemCount === 0}
            onClick={submit}
          >
            {pending ? "Creating invoice…" : "Create invoice"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              if (!window.confirm("Discard the local invoice draft?")) return;
              setDraft(newDraft());
              persist(null);
              setSearch("");
              setInventoryNo("");
              setQuantity("1");
              setItemError("");
              setValidation("");
              confirm.reset();
            }}
          >
            Discard draft
          </Button>
        </aside>
      </fieldset>
      {tailoringEditor && (
        <CheckoutTailoringDialog
          customer={invoiceCustomerLabel}
          job={tailoringEditor === "new" ? null : tailoringEditor}
          onClose={() => setTailoringEditor(null)}
          onSave={(job) => {
            update((current) => ({
              ...current,
              newTailoring:
                tailoringEditor === "new"
                  ? [...current.newTailoring, job]
                  : current.newTailoring.map((entry) => (entry.id === job.id ? job : entry)),
            }));
            setTailoringEditor(null);
          }}
        />
      )}
    </main>
  );
}

function roundMoney(amount: number): number {
  return Math.round(amount * 100) / 100;
}
