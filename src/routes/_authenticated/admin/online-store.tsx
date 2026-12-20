import { createFileRoute } from "@tanstack/react-router";
import { OnlineStoreDesk } from "@/components/app/OnlineStoreDesk";

export const Route = createFileRoute("/_authenticated/admin/online-store")({
  head: () => ({ meta: [{ title: "Online Store — Ladies Collections" }] }),
  component: () => <div className="p-4 md:p-8"><OnlineStoreDesk /></div>,
});
