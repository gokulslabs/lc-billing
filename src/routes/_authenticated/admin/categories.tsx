import { createFileRoute } from "@tanstack/react-router";
import { ProductsPage } from "./products";

export const Route = createFileRoute("/_authenticated/admin/categories")({
  head: () => ({ meta: [{ title: "Categories — Ladies Collections" }] }),
  component: CategoriesPage,
});

function CategoriesPage() {
  return <ProductsPage categories />;
}
