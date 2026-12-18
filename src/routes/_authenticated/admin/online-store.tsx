import { createFileRoute, Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_authenticated/admin/online-store")({
  head: () => ({ meta: [{ title: "Online Store — Ladies Collections" }] }),
  component: OnlineStore,
});

function OnlineStore() {
  return (
    <section className="space-y-6">
      <header>
        <h1 className="text-3xl font-semibold">Online Store</h1>
        <p className="mt-2 text-muted-foreground">
          The catalogue and order management screens are pending. Use Products and Inventory to
          prepare merchandise and barcodes in Billing.
        </p>
      </header>
      <div className="flex flex-wrap gap-3">
        <Button asChild>
          <Link to="/admin/products">View products</Link>
        </Button>
        <Button variant="outline" asChild>
          <Link to="/admin/inventory">View inventory</Link>
        </Button>
      </div>
    </section>
  );
}
