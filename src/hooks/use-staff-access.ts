import { createContext, useContext } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/use-auth";
import { apiFetch } from "@/lib/api";
import type { StaffAccess } from "@/lib/staff-access";

export function useStaffAccess() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["my-access", user?.id],
    enabled: Boolean(user),
    queryFn: () => apiFetch<StaffAccess>("/api/my-access"),
    staleTime: 30_000,
    retry: false,
  });
}

// The authenticated layout resolves permissions before mounting a child route.
export const StaffAccessContext = createContext<StaffAccess | null>(null);

export function useResolvedStaffAccess() {
  const access = useContext(StaffAccessContext);
  if (!access) throw new Error("Staff access has not loaded.");
  return access;
}
