import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/admin/store")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/online-store", replace: true });
  },
});
