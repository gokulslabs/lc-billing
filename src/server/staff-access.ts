import type { Context } from "hono";
import type { SupabaseClient } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import {
  DEFAULT_STAFF_MODULES, MODULE_KEYS, type ModuleKey, type StaffAccess,
} from "@/lib/staff-access";
import { shopRoles } from "@/server/guard";

// These tables are installed by migration 0061.
export const staffDb = supabaseAdmin as unknown as SupabaseClient;

export async function loadStaffAccess(userId: string): Promise<StaffAccess | null> {
  const roles = await shopRoles(userId);
  if (roles.error) throw new Error("Could not check staff access.");
  if (!roles.data?.length) return null;
  if (roles.data.some(({ role }) => role === "admin"))
    return { isAdmin: true, moduleKeys: [...MODULE_KEYS], masterId: null };
  const isMaster = roles.data.some(({ role }) => role === "master");
  const { data, error } = await staffDb.from("staff_module_access")
    .select("module_keys,master_id").eq("user_id", userId).maybeSingle();
  if (error && ["42P01", "PGRST205"].includes(error.code))
    return { isAdmin: false, moduleKeys: isMaster ? [] : [...DEFAULT_STAFF_MODULES], masterId: null };
  if (error) throw new Error("Could not check staff access.");
  if (isMaster)
    return { isAdmin: false, moduleKeys: data?.master_id ? ["stitching"] : [], masterId: data?.master_id ?? null };
  return {
    isAdmin: false,
    moduleKeys: data ? data.module_keys as ModuleKey[] : [...DEFAULT_STAFF_MODULES],
    masterId: data?.master_id ?? null,
  };
}

const apiModules: Record<string, ModuleKey> = {
  dashboard: "dashboard", invoices: "sales", customers: "customers",
  "stitching-orders": "stitching", expenses: "expenses", products: "products",
  "product-groups": "products", inventory: "inventory", settings: "settings",
  reports: "reports", employees: "employees", "export-records": "reports",
  counter: "attendance",
};

export async function checkModuleRequest(c: Context, access: StaffAccess): Promise<Response | null> {
  if (access.isAdmin) return null;
  const path = c.req.path;
  const method = c.req.method;
  const segment = path.split("/")[2] ?? "";
  const verification = segment === "inventory" &&
    (path.startsWith("/api/inventory/verification") ||
      (method === "POST" && /^\/api\/inventory\/[^/]+\/verify$/.test(path)));
  const module = verification ? "stock-verification"
    : segment === "counter" && path.startsWith("/api/counter/campaigns")
      ? "whatsapp" : apiModules[segment];
  if (verification && access.moduleKeys.includes("inventory")) return null;
  if (access.masterId) {
    if (method === "GET" && (path === "/api/settings" || path === "/api/stitching-orders/products"))
      return null;
    if (segment !== "stitching-orders") return c.json({ error: "Access denied." }, 403);
    if (method === "GET" && /^\/api\/stitching-orders\/?$/.test(path)) {
      if (c.req.query("view") !== "orders" || c.req.query("export"))
        return c.json({ error: "Access denied." }, 403);
      return null;
    }
    const match = path.match(/^\/api\/stitching-orders\/([0-9a-f-]{36})(?:\/(billing|status))?$/i);
    if (!match || !((method === "GET" && (!match[2] || match[2] === "billing")) ||
      (method === "PATCH" && match[2] === "status"))) return c.json({ error: "Access denied." }, 403);
    const { data, error } = await staffDb.from("stitching_orders").select("id")
      .eq("id", match[1]).eq("master_id", access.masterId).eq("customer_record", false).maybeSingle();
    return error || !data ? c.json({ error: "Order not found." }, 404) : null;
  }
  if (segment === "settings" && method === "GET" && access.moduleKeys.includes("stitching"))
    return null;
  if (!module || !access.moduleKeys.includes(module)) return c.json({ error: "Access denied." }, 403);
  return null;
}
