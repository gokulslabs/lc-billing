import { apiFetch } from "@/lib/api";
import type { SavedRecords } from "@/server/export-records";
import { expenseColumns } from "@/lib/expenses";
import type { Customer } from "@/lib/customers";
import type { Employee } from "@/lib/employees";
import { purchaseInventoryLabel, type InventoryItem, type PurchaseLine } from "@/lib/inventory";
import type { ExcelSheet } from "@/lib/excel";
import type { Product, ProductGroup } from "@/lib/products";
import {
  billStatusLabel,
  paymentModeLabel,
  isCollection,
  type InvoiceItem,
  type InvoiceSummary,
} from "@/lib/sales";
import type { StitchingGarment, StitchingProcess } from "@/lib/settings";
import type { StitchingOrder } from "@/lib/stitching";

type StockGroup = { name: string; quantity: number; amount: number };

function receiptBlank(value: string): string {
  return value.trim() ? value : "Migrated — not recorded";
}

function billRows(bills: InvoiceSummary[]): ExcelSheet["rows"] {
  return bills.map((bill) => [
    bill.billNo,
    bill.billedOn,
    bill.customerName,
    bill.gross,
    bill.discount,
    bill.total,
    bill.collected,
    bill.returnCredit,
    bill.balance,
    bill.refundDue,
    billStatusLabel(bill.status),
  ]);
}

const BILL_COLUMNS = [
  "Bill no.",
  "Date",
  "Customer",
  "Gross",
  "Discount",
  "Net",
  "Collected",
  "Return credit",
  "Balance",
  "Refund or credit due",
  "Status",
];

export async function loadMasterExportFrom(
  get: <T>(path: string) => Promise<T>,
): Promise<ExcelSheet[]> {
  const [
    customers,
    products,
    groups,
    employees,
    stock,
    current,
    purchases,
    bills,
    items,
    saved,
    unrecorded,
    liveDue,
    oldDue,
    orders,
    settings,
  ] = await Promise.all([
    get<{ customers: Customer[] }>("/api/customers?export=1"),
    get<{ products: Product[] }>("/api/products?picker=1"),
    get<{ groups: ProductGroup[] }>("/api/product-groups"),
    get<{ employees: Employee[] }>("/api/employees"),
    get<{ items: InventoryItem[] }>("/api/inventory?export=1"),
    get<{ groups: StockGroup[] }>("/api/inventory/summary"),
    get<{ purchases: PurchaseLine[]; truncated: boolean }>("/api/inventory/purchases?export=1"),
    get<{ invoices: InvoiceSummary[] }>("/api/invoices?export=1"),
    get<{ items: InvoiceItem[] }>("/api/invoices/items?export=1"),
    get<SavedRecords>("/api/export-records"),
    get<{ invoices: InvoiceSummary[] }>("/api/invoices/unrecorded?export=1"),
    get<{ invoices: InvoiceSummary[] }>("/api/invoices/due?books=new&export=1"),
    get<{ invoices: InvoiceSummary[] }>("/api/invoices/due?books=old&export=1"),
    get<{ orders: StitchingOrder[] }>("/api/stitching-orders?export=1"),
    get<{ garments: StitchingGarment[]; processes: StitchingProcess[] }>("/api/settings"),
  ]);
  if (purchases.truncated) throw new Error("Purchases did not all fit in the export.");

  const employeeNames = new Map(employees.employees.map((row) => [row.id, row.fullName]));
  const byOrder = new Map(orders.orders.map((row) => [row.id, row]));
  const byCustomer = new Map(customers.customers.map((row) => [row.id, row]));
  const byBill = new Map(bills.invoices.map((row) => [row.id, row]));
  const garments = new Map(settings.garments.map((row) => [row.id, row.name]));

  function paymentSheet(name: string, matches: (mode: string | null) => boolean): ExcelSheet {
    return {
      name,
      columns: [
        "Date",
        "Bill no.",
        "Customer",
        "Method",
        "Showroom",
        "Amount",
        "Bill ID",
        "Entry ID",
      ],
      rows: saved.payments
        .filter((row) => matches(row.mode))
        .map((row) => {
          const bill = byBill.get(row.invoice_id);
          return [
            row.paid_on,
            bill?.billNo ?? "",
            bill?.customerName ?? "",
            paymentModeLabel(row.mode),
            row.showroom,
            row.amount,
            row.invoice_id,
            row.id,
          ];
        }),
    };
  }

  function expenseSheet(sheet: "ledger" | "target"): ExcelSheet {
    return {
      name: sheet === "ledger" ? "Expenses" : "Targets",
      columns: [
        "Record ID",
        "Entry date",
        "Category",
        "Payee",
        "Non-cash method",
        ...expenseColumns(sheet),
      ],
      rows: saved.expenses
        .filter((row) => row.sheet === sheet)
        .map((row) => {
          const details = row.details;
          const cells =
            details && typeof details === "object" && !Array.isArray(details)
              ? details["cells"]
              : null;
          if (!Array.isArray(cells)) throw new Error(`Cannot read expense record ${row.id}.`);
          return [
            row.id,
            row.entry_date,
            row.category,
            row.payee,
            row.noncash_method,
            ...cells.map((value) => String(value ?? "")),
          ];
        }),
    };
  }

  return [
    {
      name: "Customers",
      columns: ["Name", "Phone", "Book no.", "Address", "Customer ID"],
      rows: customers.customers.map((customer) => [
        customer.name,
        customer.phone ?? "",
        customer.bookNo ?? "",
        customer.address ?? "",
        customer.id,
      ]),
    },
    {
      name: "Products",
      columns: ["Code", "Group", "Name", "Unit", "Price", "Group discount %"],
      rows: products.products.map((product) => [
        product.code,
        product.groupName,
        product.name,
        product.unit,
        product.price,
        product.discountPercent,
      ]),
    },
    {
      name: "Groups",
      columns: ["Group", "Code", "Discount %", "Products"],
      rows: groups.groups.map((group) => [
        group.name,
        group.code,
        group.discountPercent,
        group.productCount,
      ]),
    },
    {
      name: "Employees",
      columns: ["Name", "Email", "Mobile", "Department", "Gender", "Address", "Access"],
      rows: employees.employees.map((employee) => [
        employee.fullName,
        employee.email,
        employee.mobile ?? "",
        employee.department,
        employee.gender ?? "",
        employee.address ?? "",
        employee.role,
      ]),
    },
    {
      name: "Stock",
      columns: ["Inventory no.", "Code", "Product", "Group", "Unit", "Price", "Quantity", "Status"],
      rows: stock.items.map((item) => [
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
    {
      name: "Current stock",
      columns: ["Group", "Quantity", "Amount"],
      rows: current.groups.map((group) => [group.name, group.quantity, group.amount]),
    },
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
        "Unit",
        "Inventory nos.",
      ],
      rows: purchases.purchases.map((row) => [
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
    { name: "Bills", columns: BILL_COLUMNS, rows: billRows(bills.invoices) },
    {
      name: "Bill items",
      columns: [
        "Bill no.",
        "Date",
        "Customer",
        "Inventory no.",
        "Code",
        "Group",
        "Product",
        "Qty",
        "Rate",
        "Amount",
      ],
      rows: items.items.map((item) => [
        item.billNo,
        item.billedOn,
        item.customerName,
        item.inventoryNo,
        item.productCode,
        item.groupName,
        item.productName,
        item.quantity,
        item.rate,
        item.amount,
      ]),
    },
    paymentSheet("Payments", isCollection),
    paymentSheet("Return credits", (mode) => mode === "SALES RETURN"),
    paymentSheet("Pending promises", (mode) => mode === "PENDING"),
    {
      name: "Returned items",
      columns: [
        "Return ID",
        "Date",
        "Bill no.",
        "Inventory no.",
        "Code",
        "Product",
        "Qty",
        "Unit",
        "Line value removed",
        "Bill ID",
      ],
      rows: saved.returns.map((row) => [
        row.id,
        row.returned_on,
        row.bill_no,
        row.inventory_no,
        row.product_code,
        row.product_name,
        row.returned_quantity,
        row.unit,
        row.line_value_removed,
        row.invoice_id,
      ]),
    },
    expenseSheet("ledger"),
    expenseSheet("target"),
    {
      name: "Attendance",
      columns: ["Date", "Employee ID", "Name", "Status", "Check in", "Check out", "Note"],
      rows: saved.attendance.map((row) => [
        row.work_date,
        row.employee_id,
        employeeNames.get(row.employee_id) ?? "",
        row.status,
        row.check_in,
        row.check_out,
        row.note,
      ]),
    },
    {
      name: "Not recorded",
      columns: [
        "Bill no.",
        "Date",
        "Net",
        "Collected",
        "Return credit",
        "Balance",
        "Refund or credit due",
        "Status",
      ],
      rows: unrecorded.invoices.map((bill) => [
        bill.billNo,
        bill.billedOn,
        bill.total,
        bill.collected,
        bill.returnCredit,
        bill.balance,
        bill.refundDue,
        billStatusLabel(bill.status),
      ]),
    },
    { name: "Unpaid live", columns: BILL_COLUMNS, rows: billRows(liveDue.invoices) },
    { name: "Unpaid old", columns: BILL_COLUMNS, rows: billRows(oldDue.invoices) },
    {
      name: "Orders",
      columns: [
        "Order",
        "Bag",
        "Customer",
        "Phone",
        "Garment",
        "Ordered",
        "Delivery",
        "Status",
        "Amount",
        "Order ID",
        "Customer ID",
        "Record type",
        "Wearer",
        "Size",
        "Other measurements",
        "Design",
        "Tailoring notes",
      ],
      rows: orders.orders.map((order) => [
        order.orderNo,
        order.bagNo ?? "",
        order.customerName,
        order.customerPhone,
        order.productName,
        order.orderedOn,
        order.deliveryOn ?? "",
        order.status,
        order.amount,
        order.id,
        order.customerId,
        order.customerRecord ? "Customer record" : "Order",
        order.wearer ?? "",
        order.size ?? "",
        order.otherMeasurements ?? "",
        order.design ?? "",
        order.notes ?? "",
      ]),
    },
    {
      name: "Garments",
      columns: ["Garment"],
      rows: settings.garments.map((garment) => [garment.name]),
    },
    {
      name: "Measurements",
      columns: ["Order", "Order ID", "Customer ID", "Garment", "Field", "Value", "Entry ID"],
      rows: saved.measurements.map((row) => {
        const order = byOrder.get(row.order_id);
        return [
          order?.orderNo ?? "",
          row.order_id,
          order?.customerId ?? "",
          order?.productName ?? "",
          row.label,
          row.value,
          row.id,
        ];
      }),
    },
    {
      name: "Family measurements",
      columns: [
        "Card ID",
        "Customer ID",
        "Book no.",
        "Person",
        "Garment",
        "Field",
        "Value",
        "Updated",
      ],
      rows: saved.profiles.flatMap((row) => {
        const base = [
          row.id,
          row.customer_id,
          byCustomer.get(row.customer_id)?.bookNo ?? "",
          row.person_name,
          garments.get(row.product_id) ?? row.product_id,
        ];
        if (!Array.isArray(row.measurements))
          throw new Error(`Cannot read measurement card ${row.id}.`);
        if (!row.measurements.length) return [[...base, "", "", row.updated_at]];
        return row.measurements.map((field) => {
          if (!field || typeof field !== "object" || Array.isArray(field))
            throw new Error(`Cannot read measurement card ${row.id}.`);
          return [
            ...base,
            String(field["label"] ?? ""),
            String(field["value"] ?? ""),
            row.updated_at,
          ];
        });
      }),
    },
    {
      name: "Measurement fields",
      columns: ["Garment", "Field"],
      rows: settings.garments.flatMap((garment) =>
        garment.measurements.map((field) => [garment.name, field.label]),
      ),
    },
    {
      name: "Processes",
      columns: ["Process"],
      rows: settings.processes.map((process) => [process.name]),
    },
  ];
}

export function loadMasterExport(): Promise<ExcelSheet[]> {
  return loadMasterExportFrom(apiFetch);
}
