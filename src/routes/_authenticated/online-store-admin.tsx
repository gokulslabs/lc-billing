import { createFileRoute } from "@tanstack/react-router";
import { OnlineStoreDesk } from "@/components/app/OnlineStoreDesk";

export const Route = createFileRoute("/_authenticated/online-store-admin")({
  head: () => ({ meta: [{ title: "Online Store Admin — Ladies Collections" }] }),
  component: OnlineStoreAdmin,
});

function OnlineStoreAdmin() {
  return (
    <main className="min-h-screen bg-background text-foreground p-4 md:p-8">
      <div className="mx-auto max-w-[1800px]">
        <OnlineStoreDesk fullPage />
      </div>
    </main>
  );
}
