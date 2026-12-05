import type { Context, MiddlewareHandler } from "hono";
import { supabaseAdmin } from "@/integrations/supabase/client.server";

type ShopEnv = { Variables: { userId: string } };

export async function shopRoles(userId: string, adminOnly = false) {
  async function load(withAccess: boolean) {
    const query = supabaseAdmin.from("user_roles").select("role").eq("user_id", userId);
    if (adminOnly) query.eq("role", "admin");
    if (withAccess) query.eq("login_enabled", true);
    return await query;
  }
  const result = await load(true);
  return result.error?.code === "42703" ? load(false) : result;
}

export const requireShop: MiddlewareHandler<ShopEnv> = async (c, next) => {
  const { data, error } = await shopRoles(c.get("userId"));
  if (error) return c.json({ error: "Could not check access." }, 500);
  if (!data?.length) return c.json({ error: "You do not have access to the shop." }, 403);
  return next();
};

export async function denyUnlessAdmin(
  c: Context,
  message = "Only an admin can export.",
): Promise<Response | null> {
  const { data, error } = await shopRoles(c.get("userId"), true);
  if (error) return c.json({ error: "Could not check access." }, 500);
  if (!data?.length) return c.json({ error: message }, 403);
  return null;
}
