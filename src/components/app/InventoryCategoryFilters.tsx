import type { ProductGroup } from "@/lib/products";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export function InventoryCategoryFilters({
  groups,
  categoryId,
  subcategoryId,
  onChange,
}: {
  groups: ProductGroup[];
  categoryId: string;
  subcategoryId: string;
  onChange: (categoryId: string, subcategoryId: string) => void;
}) {
  const subcategories = groups.filter((group) => group.parentId === categoryId);
  return (
    <>
      <Select
        value={categoryId || "all"}
        onValueChange={(value) => onChange(value === "all" ? "" : value, "")}
      >
        <SelectTrigger aria-label="Category" className="w-full">
          <SelectValue placeholder="All categories" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All categories</SelectItem>
          {groups
            .filter((group) => !group.parentId)
            .map((group) => (
              <SelectItem key={group.id} value={group.id}>
                {group.name}
              </SelectItem>
            ))}
        </SelectContent>
      </Select>
      <Select
        value={subcategoryId || "all"}
        disabled={!subcategories.length}
        onValueChange={(value) => onChange(categoryId, value === "all" ? "" : value)}
      >
        <SelectTrigger aria-label="Subcategory" className="w-full">
          <SelectValue placeholder="All subcategories" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">All subcategories</SelectItem>
          {subcategories.map((group) => (
            <SelectItem key={group.id} value={group.id}>
              {group.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </>
  );
}
