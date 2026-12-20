import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/online-store")({
  beforeLoad: () => {
    throw redirect({ to: "/admin/online-store", replace: true });
  },
});
