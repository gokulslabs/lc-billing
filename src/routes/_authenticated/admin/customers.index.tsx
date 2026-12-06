import { useDeferredValue, useState } from "react";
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
  const deferred = useDeferredValue(q);
  const [filter, setFilter] = useState("all");
  const [minVisitDays, setMinVisitDays] = useState("");
  const [maxVisitDays, setMaxVisitDays] = useState("");
  const [minNetBilled, setMinNetBilled] = useState("");
  const [maxNetBilled, setMaxNetBilled] = useState("");
  const [page, setPage] = useState(1);
  const [sort, setSort] = useState<{ column: string; direction: "asc" | "desc" }>({
    column: "name",
    direction: "asc",
  });
  const columns = [{ id: "name", label: "Customer" }];
  const [editor, setEditor] = useState<Customer | "new" | null>(null);
  function listParams() {
    const params = new URLSearchParams({ sort: sort.column, dir: sort.direction });
    if (deferred.trim()) params.set("q", deferred.trim());
    if (filter === "not-recorded") params.set("filter", filter);
    if (minVisitDays !== "") params.set("minVisitDays", minVisitDays);
    if (maxVisitDays !== "") params.set("maxVisitDays", maxVisitDays);
    if (minNetBilled !== "") params.set("minNetBilled", minNetBilled);
    if (maxNetBilled !== "") params.set("maxNetBilled", maxNetBilled);
    return params;
  }
  const hasActivityFilters = Boolean(minVisitDays || maxVisitDays || minNetBilled || maxNetBilled);
  const hasFilters = filter !== "all" || hasActivityFilters;
  const customers = useQuery({
    queryKey: [
      "customers",
      deferred,
      page,
      sort,
      filter,
      minVisitDays,
      maxVisitDays,
      minNetBilled,
      maxNetBilled,
    ],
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
              const data = await apiFetch<{ customers: Customer[] }>(
                `/api/customers?${params.toString()}`,
              );
              return [
                {
                  name: "Customers",
                  columns: ["Name", "Phone", "Book no.", "Address"],
                  rows: data.customers.map((customer) => [
                    customer.name,
                    customer.phone ?? "",
                    customer.bookNo ?? "",
                    customer.address ?? "",
                  ]),
                },
              ];
            }}
          />
          <PrintTableButton
            title="CUSTOMERS LIST"
            load={async () => {
              const params = listParams();
              params.set("export", "1");
              const data = await apiFetch<{ customers: Customer[] }>(
                `/api/customers?${params.toString()}`,
              );
              return {
                columns: ["SL.NO.", "NAME", "ADDRESS", "PHONE NO.", "BOOK NO."],
                rows: data.customers.map((customer, index) => [
                  index + 1,
                  customer.name,
                  customer.address ?? "",
                  customer.phone ?? "",
                  customer.bookNo ?? "",
                ]),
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
              </SelectContent>
            </Select>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Billed visit days</span>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min="0"
                  step="1"
                  aria-label="Minimum billed visit days"
                  placeholder="Min"
                  value={minVisitDays}
                  className="w-24"
                  onChange={(event) => {
                    setMinVisitDays(event.target.value);
                    setPage(1);
                  }}
                />
                <span className="text-muted-foreground">to</span>
                <Input
                  type="number"
                  min="0"
                  step="1"
                  aria-label="Maximum billed visit days"
                  placeholder="Max"
                  value={maxVisitDays}
                  className="w-24"
                  onChange={(event) => {
                    setMaxVisitDays(event.target.value);
                    setPage(1);
                  }}
                />
              </div>
            </div>
            <div className="flex flex-col gap-1">
              <span className="text-xs text-muted-foreground">Net billed (₹)</span>
              <div className="flex items-center gap-2">
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  aria-label="Minimum net billed rupees"
                  placeholder="Min ₹"
                  value={minNetBilled}
                  className="w-28"
                  onChange={(event) => {
                    setMinNetBilled(event.target.value);
                    setPage(1);
                  }}
                />
                <span className="text-muted-foreground">to</span>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  aria-label="Maximum net billed rupees"
                  placeholder="Max ₹"
                  value={maxNetBilled}
                  className="w-28"
                  onChange={(event) => {
                    setMaxNetBilled(event.target.value);
                    setPage(1);
                  }}
                />
              </div>
            </div>
            {hasFilters ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setFilter("all");
                  setMinVisitDays("");
                  setMaxVisitDays("");
                  setMinNetBilled("");
                  setMaxNetBilled("");
                  setPage(1);
                }}
              >
                Clear filters
              </Button>
            ) : null}
            <Select
              value={sort.column}
              onValueChange={(column) => {
                setSort({ column, direction: "asc" });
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
                      {activity[customer.id]?.purchaseDays} billed visit days ·{" "}
                      {formatRupees(activity[customer.id]?.billed ?? 0)} net billed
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
                    <TableHead>Billed visit days</TableHead>
                    <TableHead>Net billed</TableHead>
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
                        <TableCell className="tabular-nums">{entry?.purchaseDays ?? "—"}</TableCell>
                        <TableCell className="whitespace-nowrap font-medium tabular-nums">
                          {entry ? formatRupees(entry.billed) : "—"}
                        </TableCell>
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
