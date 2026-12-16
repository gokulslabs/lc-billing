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
