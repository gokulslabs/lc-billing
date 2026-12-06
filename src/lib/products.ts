import { z } from "zod";

export const UNITS = ["NO", "MT"] as const;
export type Unit = (typeof UNITS)[number];

export type ProductGroup = {
  id: string;
  name: string;
  code: string;
  discountPercent: number;
  productCount: number;
  parentId?: string | null;
};

export function categoryGroupIds(
  groups: readonly Pick<ProductGroup, "id" | "parentId">[],
  categoryId: string,
): string[] {
  return [
    categoryId,
    ...groups.filter((group) => group.parentId === categoryId).map(({ id }) => id),
  ];
}

export type CategoryStock = {
  availableProducts: number;
  pieces: number;
  metres: number;
};

export type Product = {
  id: string;
  groupId: string;
  groupName: string;
  groupCode: string;
  discountPercent: number;
  code: string;
  name: string;
  unit: Unit;
  price: number;
  size?: string | null;
};

const groupCode = z
  .string()
  .trim()
  .min(1, "Enter a group code.")
  .max(12, "Group code is too long.")
  .transform((value) => value.toUpperCase());

export const productGroupSchema = z.object({
  name: z.string().trim().min(1, "Enter a group name.").max(80, "Group name is too long."),
  code: groupCode,
  parentId: z.string().uuid("Choose a main category.").nullable().optional(),
  discountPercent: z
    .number()
    .min(0, "Discount cannot be negative.")
    .max(100, "Discount cannot pass 100."),
});

export const productSchema = z.object({
  groupId: z.string().uuid("Choose a product group."),
  name: z.string().trim().min(1, "Enter a product name.").max(120, "Product name is too long."),
  code: z
    .string()
    .trim()
    .max(40, "Product code is too long.")
    .transform((value) => value.toUpperCase()),
  size: z.string().trim().max(40, "Use at most 40 characters for size.").optional(),
  unit: z.enum(UNITS, { message: "Choose NO or MT." }),
  price: z.number().min(0, "Price cannot be negative.").max(9_999_999, "Price is too large."),
});

export type ProductGroupInput = z.infer<typeof productGroupSchema>;
export type ProductInput = z.infer<typeof productSchema>;

export const PRODUCT_SORTS = [
  { id: "name-asc", label: "Name A to Z" },
  { id: "name-desc", label: "Name Z to A" },
  { id: "price-desc", label: "Most costly" },
  { id: "price-asc", label: "Least costly" },
  { id: "code-asc", label: "Code A to Z" },
  { id: "code-desc", label: "Code Z to A" },
  { id: "group-asc", label: "Group A to Z" },
  { id: "group-desc", label: "Group Z to A" },
  { id: "unit-asc", label: "Unit A to Z" },
  { id: "unit-desc", label: "Unit Z to A" },
  { id: "discount-desc", label: "Highest discount" },
  { id: "discount-asc", label: "Lowest discount" },
] as const;

export type ProductSort = (typeof PRODUCT_SORTS)[number]["id"];

export function productSort(value: string | undefined): {
  id: ProductSort;
  column: "name" | "code" | "price" | "group" | "discount" | "unit";
  ascending: boolean;
} {
  const id = PRODUCT_SORTS.some((sort) => sort.id === value) ? (value as ProductSort) : "name-asc";
  const column = id.slice(0, id.lastIndexOf("-")) as
    "name" | "code" | "price" | "group" | "discount" | "unit";
  return { id, column, ascending: id.endsWith("-asc") };
}

export function unitLabel(unit: string): string {
  if (unit === "NO") return "NO";
  if (unit === "MT") return "MT";
  return unit;
}

export function formatRupees(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(amount);
}

export function nextProductCode(groupCode: string, existingCodes: readonly string[]): string {
  const prefix = groupCode.trim().toUpperCase();
  const pattern = new RegExp(`^${prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}-?(\\d+)$`);
  let max = 0;
  for (const code of existingCodes) {
    const match = pattern.exec(code.trim().toUpperCase());
    const serial = match?.[1] ? Number(match[1]) : 0;
    if (Number.isFinite(serial)) max = Math.max(max, serial);
  }
  return `${prefix}-${String(max + 1).padStart(4, "0")}`;
}

export function zodMessage(error: z.ZodError): string {
  return error.issues[0]?.message ?? "Check the form and try again.";
}
