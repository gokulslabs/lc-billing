import { useState } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import { formatRupees } from "@/lib/products";
import { Eye, History, Pencil, Plus, Trash2 } from "lucide-react";
import type { Customer, CustomerActivity } from "@/lib/customers";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { PrintTableButton } from "@/components/app/PrintTableButton";
import { ListFooter } from "@/components/app/ListFooter";
import { DeskTable, PhoneCard, PhoneCards } from "@/components/app/PhoneList";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { CustomerDialog } from "@/components/app/CustomerDialog";
import { useDebouncedValue } from "@/hooks/use-debounced-value";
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

export const Route = createFileRoute("/_authenticated/admin/customers/")({
  head: () => ({
    meta: [
      { title: "Customers — Ladies Collections" },
      {
        name: "description",
        content: "Customer names, phones and book numbers for Ladies Collections.",
      },
    ],
  }),
  component: CustomersPage,
});

function CustomersPage() {
  const queryClient = useQueryClient();
  const [q, setQ] = useState("");
  const deferred = useDebouncedValue(q.trim());
  const [filter, setFilter] = useState("all");
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ column: string; direction: "asc" | "desc" }>({
    column: "name",
    direction: "asc",
  });
  const columns = [{ id: "name", label: "Customer" }];
  const [editor, setEditor] = useState<Customer | "new" | null>(null);
  function listParams() {
    const params = new URLSearchParams({ sort: sort.column, dir: sort.direction });
    if (deferred) params.set("q", deferred);
    if (filter !== "all") params.set("filter", filter);
    return params;
  }
  const hasFilters = filter !== "all";
  const customers = useQuery({
    queryKey: ["customers", deferred, page, sort, filter],
    queryFn: () => {
      const params = listParams();
      params.set("page", String(page));
      params.set("activity", "1");
      return apiFetch<{
        customers: Customer[];
        total: number;
        activity?: Record<string, CustomerActivity> | null;
      }>(`/api/customers?${params.toString()}`);
    },
  });
  const rows = customers.data?.customers ?? [];
  const activity = customers.data?.activity;
  function remove(customer: Customer) {
    if (!window.confirm(`Remove ${customer.name}? This cannot be undone.`)) return;
    void apiFetch(`/api/customers/${customer.id}`, { method: "DELETE" })
      .then(() => queryClient.invalidateQueries({ queryKey: ["customers"] }))
      .catch((error: Error) => toast.error(error.message));
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-semibold">Customers</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Manage customer cards, purchases, and tailoring history.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ExportExcelButton
            filename="customers"
            load={async () => {
              const params = listParams();
              params.set("export", "1");
              params.set("activity", "1");
              const data = await apiFetch<{
                customers: Customer[];
                activity?: Record<string, CustomerActivity> | null;
              }>(`/api/customers?${params.toString()}`);
              return [
                {
                  name: "Customers",
                  columns: [
                    "Name",
                    "Phone",
                    "Book no.",
                    "Address",
                    "Bills",
                    "Billed visit days",
                    "Net billed",
                    "Recorded returns",
                    "Outstanding balance",
                    "Bills due",
                    "Store credit",
                  ],
                  rows: data.customers.map((customer) => {
                    const entry = data.activity?.[customer.id];
                    return [
                      customer.name,
                      customer.phone ?? "",
                      customer.bookNo ?? "",
                      customer.address ?? "",
                      entry?.billCount ?? "",
                      entry?.purchaseDays ?? "",
                      entry ? entry.billed : "",
                      entry ? entry.recordedReturns : "",
                      entry ? entry.outstandingBalance : "",
                      entry?.dueBillCount ?? "",
                      "Not tracked",
                    ];
                  }),
                },
              ];
            }}
          />
          <PrintTableButton
            title="CUSTOMERS LIST"
            load={async () => {
              const params = listParams();
              params.set("export", "1");
              params.set("activity", "1");
              const data = await apiFetch<{
                customers: Customer[];
                activity?: Record<string, CustomerActivity> | null;
              }>(`/api/customers?${params.toString()}`);
              return {
                columns: [
                  "SL.NO.",
                  "NAME",
                  "ADDRESS",
                  "PHONE NO.",
                  "BOOK NO.",
                  "BILLS",
                  "BILLED VISIT DAYS",
                  "NET BILLED",
                  "RECORDED RETURNS",
                  "OUTSTANDING BALANCE",
                  "BILLS DUE",
                  "STORE CREDIT",
                ],
                rows: data.customers.map((customer, index) => {
                  const entry = data.activity?.[customer.id];
                  return [
                    index + 1,
                    customer.name,
                    customer.address ?? "",
                    customer.phone ?? "",
                    customer.bookNo ?? "",
                    entry?.billCount ?? "",
                    entry?.purchaseDays ?? "",
                    entry?.billed ?? "",
                    entry?.recordedReturns ?? "",
                    entry?.outstandingBalance ?? "",
                    entry?.dueBillCount ?? "",
                    "Not tracked",
                  ];
                }),
              };
            }}
          />
          <Button onClick={() => setEditor("new")}>
            <Plus aria-hidden /> Add customer
          </Button>
        </div>
      </div>
      <section className="min-w-0 rounded-xl border bg-card" aria-label="Customer list">
        <div className="flex flex-wrap items-center gap-3 p-4">
          <Input
            aria-label="Search customers"
            value={q}
            onChange={(event) => {
              setQ(event.target.value);
              setPage(1);
            }}
            placeholder="Search name, phone, book number or address"
            className="w-full max-w-sm"
          />
          {customers.data ? (
            <p className="ml-auto text-sm text-muted-foreground">
              {customers.data.total.toLocaleString("en-IN")} records
            </p>
          ) : null}
        </div>
        <details className="border-b px-4 pb-3 text-sm">
          <summary className="w-fit cursor-pointer text-muted-foreground hover:text-foreground">
            More filters{hasFilters ? " · filter active" : ""}
          </summary>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Select
              value={filter}
              onValueChange={(value) => {
                setFilter(value);
                setPage(1);
              }}
            >
              <SelectTrigger aria-label="Filter customers" className="w-44">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All customers</SelectItem>
                <SelectItem value="not-recorded">Not recorded</SelectItem>
                <SelectItem value="has-balance">Has balance due</SelectItem>
              </SelectContent>
            </Select>
            {hasFilters ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setFilter("all");
                  setPage(1);
                }}
              >
                Clear filters
              </Button>
            ) : null}
            <Select
              value={sort.column}
              onValueChange={(column) => {
                setSort({
                  column,
                  direction: ["bill_count", "visit_days", "net_billed", "outstanding"].includes(
                    column,
                  )
                    ? "desc"
                    : "asc",
                });
                setPage(1);
              }}
            >
              <SelectTrigger aria-label="Sort customers" className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {[
                  ["name", "Name"],
                  ["phone", "Phone"],
                  ["book_no", "Book no."],
                  ["address", "Address"],
                  ["bill_count", "Highest number of bills"],
                  ["visit_days", "Most billed visit days"],
                  ["net_billed", "Highest net billed"],
                  ["outstanding", "Highest outstanding balance"],
                ].map(([id, label]) => (
                  <SelectItem key={id} value={id!}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Toggle customer sort direction"
              onClick={() => {
                setSort({ ...sort, direction: sort.direction === "asc" ? "desc" : "asc" });
                setPage(1);
              }}
            >
              {sort.direction === "asc" ? "Ascending" : "Descending"}
            </Button>
          </div>
        </details>
        {customers.isLoading ? (
          <p role="status" className="p-4 text-sm text-muted-foreground">
            Loading…
          </p>
        ) : null}
        {customers.error instanceof Error ? (
          <p role="alert" className="p-4 text-sm text-destructive">
            {customers.error.message}
          </p>
        ) : null}
        {customers.isSuccess && rows.length === 0 ? (
          <p className="p-4 text-sm text-muted-foreground">No customers match these filters.</p>
        ) : null}
        {rows.length > 0 ? (
          <>
            <PhoneCards>
              {rows.map((customer) => (
                <PhoneCard
                  key={customer.id}
                  title={
                    <Link
                      to="/admin/customers/$customerId"
                      params={{ customerId: customer.id }}
                      className="hover:underline"
                    >
                      {customer.name}
                    </Link>
                  }
                  detail={
                    [customer.phone, customer.bookNo, customer.address]
                      .filter(Boolean)
                      .join(" · ") || "No phone or address"
                  }
                >
                  {activity?.[customer.id] ? (
                    <p className="w-full text-xs text-muted-foreground">
                      {activity[customer.id]?.billCount} bills ·{" "}
                      {activity[customer.id]?.purchaseDays} billed visit days ·{" "}
                      {formatRupees(activity[customer.id]?.billed ?? 0)} net billed ·{" "}
                      {formatRupees(activity[customer.id]?.recordedReturns ?? 0)} returns ·{" "}
                      {formatRupees(activity[customer.id]?.outstandingBalance ?? 0)} due on{" "}
                      {activity[customer.id]?.dueBillCount ?? 0} bills
                    </p>
                  ) : null}
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => setEditor(customer)}
                  >
                    Edit
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    className="rounded-full"
                    onClick={() => remove(customer)}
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
                    {columns.map(({ id, label }) => (
                      <TableHead
                        key={id}
                        aria-sort={
                          sort.column === id
                            ? sort.direction === "asc"
                              ? "ascending"
                              : "descending"
                            : undefined
                        }
                      >
                        <button
                          type="button"
                          className="cursor-pointer hover:underline"
                          onClick={() => {
                            setSort({
                              column: id,
                              direction:
                                sort.column === id && sort.direction === "asc" ? "desc" : "asc",
                            });
                            setPage(1);
                          }}
                        >
                          {label}{" "}
                          <span aria-hidden="true">
                            {sort.column === id ? (sort.direction === "asc" ? "↑" : "↓") : "↕"}
                          </span>
                        </button>
                      </TableHead>
                    ))}
                    <TableHead>Bills</TableHead>
                    <TableHead>Billed visit days</TableHead>
                    <TableHead>Net billed</TableHead>
                    <TableHead>Recorded returns</TableHead>
                    <TableHead>Outstanding</TableHead>
                    <TableHead>Bills due</TableHead>
                    <TableHead>Tailoring orders</TableHead>
                    <TableHead>Last purchase</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((customer) => {
                    const entry = activity?.[customer.id];
                    const initials = customer.name
                      .trim()
                      .split(/\s+/)
                      .slice(0, 2)
                      .map((part) => part[0])
                      .join("")
                      .toUpperCase();
                    return (
                      <TableRow key={customer.id}>
                        <TableCell>
                          <div className="flex min-w-44 items-center gap-3">
                            <span
                              aria-hidden
                              className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary"
                            >
                              {initials}
                            </span>
                            <div>
                              <Link
                                to="/admin/customers/$customerId"
                                params={{ customerId: customer.id }}
                                className="font-medium hover:underline"
                              >
                                {customer.name}
                              </Link>
                              <p className="text-xs text-muted-foreground">
                                {[customer.phone, customer.bookNo && `Book ${customer.bookNo}`]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                              {customer.address ? (
                                <p
                                  className="max-w-56 truncate text-xs text-muted-foreground"
                                  title={customer.address}
                                >
                                  {customer.address}
                                </p>
                              ) : null}
                            </div>
                          </div>
                        </TableCell>
                        <TableCell className="tabular-nums">{entry?.billCount ?? "—"}</TableCell>
                        <TableCell className="tabular-nums">{entry?.purchaseDays ?? "—"}</TableCell>
                        <TableCell className="whitespace-nowrap font-medium tabular-nums">
                          {entry ? formatRupees(entry.billed) : "—"}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <span className="font-medium tabular-nums">
                            {entry ? formatRupees(entry.recordedReturns) : "—"}
                          </span>
                          <p className="text-xs text-muted-foreground">
                            returns · credit not tracked
                          </p>
                        </TableCell>
                        <TableCell className="whitespace-nowrap font-medium tabular-nums">
                          {entry ? (
                            <Link
                              to="/admin/customers/$customerId"
                              params={{ customerId: customer.id }}
                              hash="customer-history"
                              className="hover:underline"
                              aria-label={`View bills and outstanding balance for ${customer.name}`}
                            >
                              {formatRupees(entry.outstandingBalance)}
                            </Link>
                          ) : (
                            "—"
                          )}
                        </TableCell>
                        <TableCell className="tabular-nums">{entry?.dueBillCount ?? "—"}</TableCell>
                        <TableCell>
                          {entry?.orderCount ?? "—"}{" "}
                          {entry?.openOrders ? (
                            <span className="whitespace-nowrap rounded-full bg-primary/10 px-2 py-1 text-xs text-primary">
                              {entry.openOrders} open
                            </span>
                          ) : null}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {entry?.lastPurchase?.split("-").reverse().join("-") ?? "—"}
                        </TableCell>
                        <TableCell>
                          <div className="flex justify-end">
                            <Button
                              asChild
                              variant="ghost"
                              size="icon"
                              aria-label={`View ${customer.name}`}
                            >
                              <Link
                                to="/admin/customers/$customerId"
                                params={{ customerId: customer.id }}
                              >
                                <Eye aria-hidden />
                              </Link>
                            </Button>
                            <Button asChild variant="ghost" size="icon">
                              <Link
                                to="/admin/customers/$customerId"
                                params={{ customerId: customer.id }}
                                hash="customer-history"
                                aria-label={`History for ${customer.name}`}
                              >
                                <History aria-hidden />
                              </Link>
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Edit ${customer.name}`}
                              onClick={() => setEditor(customer)}
                            >
                              <Pencil aria-hidden />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={`Remove ${customer.name}`}
                              onClick={() => remove(customer)}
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
        {activity === null && rows.length ? (
          <p className="px-4 text-sm text-muted-foreground">
            Purchase and tailoring totals are temporarily unavailable.
          </p>
        ) : null}
        <div className="p-4">
          <ListFooter
            page={page}
            total={customers.data?.total ?? 0}
            shown={rows.length}
            onPage={setPage}
          />
        </div>
      </section>
      <CustomerDialog
        open={editor !== null}
        customer={editor === "new" ? null : editor}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
        onSaved={() => {
          setEditor(null);
          void queryClient.invalidateQueries({ queryKey: ["customers"] });
        }}
      />
    </div>
  );
}
