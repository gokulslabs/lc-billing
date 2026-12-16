import { expect, it, vi } from "vitest";
import { exportRecords } from "./export-records";

const { from } = vi.hoisted(() => ({ from: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { from } }));

it("checks admin access before reading export rows", async () => {
  const roles = { select: () => roles, eq: vi.fn(() => roles), data: [], error: null };
  from.mockReturnValueOnce(roles);
  const response = await exportRecords.request("/");
  expect(response.status).toBe(403);
  expect(from).toHaveBeenCalledTimes(1);
  expect(from).toHaveBeenCalledWith("user_roles");
  expect(roles.eq).toHaveBeenCalledWith("role", "admin");
});
