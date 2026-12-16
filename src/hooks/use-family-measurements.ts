import { useQuery } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api";
import type { FamilyMeasurement } from "@/lib/tailoring-workflow";

export function useFamilyMeasurements(customerId: string, enabled = true) {
  return useQuery({
    queryKey: ["family-measurements", customerId],
    enabled: enabled && Boolean(customerId),
    queryFn: () =>
      apiFetch<{ available: boolean; profiles: FamilyMeasurement[] }>(
        `/api/customers/${encodeURIComponent(customerId)}/measurement-profiles`,
      ),
  });
}
