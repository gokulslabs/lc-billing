import {
  Boxes,
  CalendarCheck,
  MessageSquare,
  ClipboardCheck,
  FileBarChart,
  Receipt,
  LayoutDashboard,
  Scissors,
  Settings,
  ShoppingBag,
  Store,
  Tag,
  Users,
  UserRound,
  type LucideIcon,
} from "lucide-react";

export type AppModule = {
  key: string;
  label: string;
  blurb: string;
  icon: LucideIcon;
  to?:
    | "/admin/dashboard"
    | "/admin/employees"
    | "/admin/products"
    | "/admin/online-store"
    | "/admin/customers"
    | "/admin/inventory"
    | "/admin/sales"
    | "/admin/stitching"
    | "/admin/settings"
    | "/admin/stock-verification"
    | "/admin/reports"
    | "/admin/reports/advanced-analytics"
    | "/admin/expenses"
    | "/admin/categories"
    | "/admin/attendance"
    | "/admin/whatsapp";
};

// `to` is set only for modules that are built. Others show as "Soon".
export const MODULES: AppModule[] = [
  {
    key: "dashboard",
    label: "Overview",
    blurb: "Today at a glance",
    icon: LayoutDashboard,
    to: "/admin/dashboard",
  },
  {
    key: "employees",
    label: "Team",
    blurb: "Staff and access",
    icon: UserRound,
    to: "/admin/employees",
  },
  {
    key: "products",
    label: "Products",
    blurb: "Catalogue and prices",
    icon: Tag,
    to: "/admin/products",
  },
  {
    key: "online-store",
    label: "Online Store",
    blurb: "Online catalogue and orders",
    icon: Store,
    to: "/admin/online-store",
  },
  {
    key: "customers",
    label: "Customers",
    blurb: "Contacts and history",
    icon: Users,
    to: "/admin/customers",
  },
  {
    key: "inventory",
    label: "Inventory",
    blurb: "Stock and barcodes",
    icon: Boxes,
    to: "/admin/inventory",
  },
  {
    key: "sales",
    label: "Invoices",
    blurb: "Invoices and payments",
    icon: ShoppingBag,
    to: "/admin/sales",
  },
  {
    key: "expenses",
    label: "Expenses",
    blurb: "Daily expenses and income",
    icon: Receipt,
    to: "/admin/expenses",
  },
  {
    key: "stitching",
    label: "Tailoring",
    blurb: "Tailoring orders",
    icon: Scissors,
    to: "/admin/stitching",
  },
  {
    key: "settings",
    label: "Settings",
    blurb: "Garments, measurements, and processes",
    icon: Settings,
    to: "/admin/settings",
  },
  {
    key: "stock-verification",
    label: "Stock verification",
    blurb: "Scan the shelf and see what is short",
    icon: ClipboardCheck,
    to: "/admin/stock-verification",
  },
  {
    key: "reports",
    label: "Reports",
    blurb: "Bills, collections, and stock",
    icon: FileBarChart,
    to: "/admin/reports",
  },
  {
    key: "attendance",
    label: "Attendance",
    blurb: "Daily staff attendance",
    icon: CalendarCheck,
    to: "/admin/attendance",
  },
  {
    key: "whatsapp",
    label: "WhatsApp",
    blurb: "Saved campaign drafts",
    icon: MessageSquare,
    to: "/admin/whatsapp",
  },
];

export const MODULE_GROUPS = [
  { title: "Daily work", keys: ["dashboard", "sales", "customers", "stitching", "expenses"] },
  { title: "Catalogue", keys: ["products", "inventory", "online-store", "stock-verification", "settings"] },
  { title: "Management", keys: ["reports", "attendance", "employees"] },
];

export const NESTED_MODULES = {
  "/admin/stock-verification": { to: "/admin/inventory", label: "Inventory" },
  "/admin/reports/advanced-analytics": { to: "/admin/reports", label: "Reports" },
} as const;
