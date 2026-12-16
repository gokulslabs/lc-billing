export const MODULE_KEYS = [
  "dashboard", "sales", "customers", "stitching", "expenses", "products", "inventory",
  "settings", "stock-verification", "reports", "attendance", "employees", "whatsapp",
] as const;
export type ModuleKey = (typeof MODULE_KEYS)[number];

export const DEFAULT_STAFF_MODULES: ModuleKey[] = [
  "dashboard", "sales", "customers", "stitching", "expenses", "products", "inventory",
  "settings", "stock-verification", "reports",
];

export type StaffAccess = {
  isAdmin: boolean;
  moduleKeys: ModuleKey[];
  masterId: string | null;
};
export type MasterOption = { id: string; name: string };
