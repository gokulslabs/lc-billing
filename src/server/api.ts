import { z } from "zod";
import { denyUnlessAdmin } from "@/server/guard";
import { Hono } from "hono";
import type { User } from "@supabase/supabase-js";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { passwordProblem } from "@/lib/password";
import { counterWorkspaceRoutes } from "@/server/counter-workspace";
import { customerRoutes } from "@/server/customers";
import { exportRecords } from "@/server/export-records";
import { expenseRoutes } from "@/server/expenses";
import { dashboardRoutes } from "@/server/dashboard";
import { inventoryRoutes } from "@/server/inventory";
import { salesRoutes } from "@/server/sales";
import { reportRoutes } from "@/server/reports";
import { settingsRoutes } from "@/server/settings";
import { stitchingRoutes } from "@/server/stitching";
import { productGroupRoutes, productRoutes } from "@/server/products";
import { readAll } from "@/server/read-all";
import { checkModuleRequest, loadStaffAccess, staffDb } from "@/server/staff-access";
import { MODULE_KEYS } from "@/lib/staff-access";
import {
  blankToNull,
  isDepartment,
  createEmployeeSchema,
  setPasswordSchema,
  updateEmployeeSchema,
  wouldRemoveLastAdmin,
  zodMessage,
  type AppRole,
  type Employee,
} from "@/lib/employees";

type Variables = { userId: string };

type EmployeeRow = {
  id: string;
  full_name: string;
  email: string;
  mobile: string | null;
  department: string;
  gender: string | null;
  address: string | null;
  created_at: string;
};

const api = new Hono<{ Variables: Variables }>();

api.get("/api/health", (c) => c.json({ ok: true }));

api.get("/api/ready", async (c) => {
  const { error } = await supabaseAdmin.from("product_groups").select("id").limit(1);
  if (error) return c.json({ ok: false }, 503);
  return c.json({ ok: true });
});

api.use("/api/*", async (c, next) => {
  const header = c.req.header("authorization") ?? "";
  const token = header.startsWith("Bearer ") ? header.slice("Bearer ".length).trim() : "";
  if (!token) return c.json({ error: "Sign in required." }, 401);

  const { data, error } = await supabaseAdmin.auth.getUser(token);
  if (error || !data.user) return c.json({ error: "Sign in required." }, 401);

  c.set("userId", data.user.id);
  const access = await loadStaffAccess(data.user.id);
  if (!access) return c.json({ error: "You do not have access to the shop." }, 403);
  if (c.req.path !== "/api/my-access") {
    const denied = await checkModuleRequest(c, access);
    if (denied) return denied;
  }
  return next();
});

api.get("/api/my-access", async (c) => c.json(await loadStaffAccess(c.get("userId"))));

const employees = new Hono<{ Variables: Variables }>();

employees.use("*", async (c, next) => {
  const denied = await denyUnlessAdmin(c, "Only an admin can manage employees.");
  return denied ?? next();
});

employees.get("/", async (c) => {
  const [loaded, roles, archived] = await Promise.all([
    readAll<EmployeeRow>((from, to) =>
      supabaseAdmin
        .from("employees")
        .select("id, full_name, email, mobile, department, gender, address, created_at")
        .order("full_name")
        .order("id")
        .range(from, to),
    ),
    loadRoles(),
    readAll<{ id: string; archived_at: string | null }>((from, to) =>
      supabaseAdmin
        .from("employees")
        .select("id,archived_at")
        .not("archived_at", "is", null)
        .order("id")
        .range(from, to),
    ),
  ]);
  if (!loaded || loaded.truncated || !roles)
    return c.json({ error: "Could not load employees." }, 500);
  const archivedById = new Map(archived?.rows.map(({ id, archived_at }) => [id, archived_at]));
  return c.json({
    accessAvailable: roles.available && archived !== null,
    employees: loaded.rows.map((row) => {
      const role = roles.entries.get(row.id);
      return {
        ...toEmployee(row, role?.role ?? null),
        loginEnabled: role?.enabled ?? false,
        archivedAt: archivedById.get(row.id) ?? null,
      };
    }),
  });
});

employees.patch("/:id/access", async (c) => {
  const member = z.uuid().safeParse(c.req.param("id"));
  const input = z
    .object({ action: z.enum(["allow", "block", "archive"]) })
    .safeParse(await readJson(c));
  if (!member.success || !input.success)
    return c.json({ error: "Choose a team member and access action." }, 400);
  const { error } = await supabaseAdmin.rpc("shop_update_team_access", {
    actor: c.get("userId"),
    member: member.data,
    next_role: null,
    access_action: input.data.action,
  });
  if (error?.code === "PT409") return c.json({ error: error.message }, 409);
  if (error?.code === "PGRST202")
    return c.json({ error: "Login controls need the database update." }, 503);
  if (error) return c.json({ error: "Could not update login access." }, 500);
  return c.json({ ok: true });
});

employees.get("/:id/modules", async (c) => {
  const id = z.uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Choose a staff member." }, 400);
  const [profile, masters] = await Promise.all([
    staffDb.from("staff_module_access").select("module_keys,master_id").eq("user_id", id.data).maybeSingle(),
    staffDb.from("tailoring_masters").select("id,name").eq("active", true).order("name"),
  ]);
  if (profile.error || masters.error)
    return c.json({ error: "Apply the staff access database update first." }, 503);
  return c.json({ access: profile.data, masters: masters.data });
});

employees.patch("/:id/modules", async (c) => {
  const id = z.uuid().safeParse(c.req.param("id"));
  const input = z.object({
    moduleKeys: z.array(z.enum(MODULE_KEYS)).max(MODULE_KEYS.length),
    masterId: z.uuid().nullable(),
  }).safeParse(await readJson(c));
  if (!id.success || !input.success) return c.json({ error: "Choose valid staff access." }, 400);
  const { error } = await staffDb.rpc("shop_set_staff_modules", {
    p_actor: c.get("userId"), p_user: id.data, p_modules: input.data.moduleKeys,
    p_master: input.data.masterId,
  });
  if (error?.code === "PT409") return c.json({ error: error.message }, 409);
  if (error?.code === "23505") return c.json({ error: "This master is already linked to another account." }, 409);
  if (error) return c.json({ error: "Could not save staff access. Check whether this master is already linked." }, 500);
  return c.json({ ok: true });
});

employees.post("/", async (c) => {
  const parsed = createEmployeeSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);

  const input = parsed.data;
  const problem = passwordProblem(input.password, input.email);
  if (problem) return c.json({ error: problem }, 400);

  const email = input.email.toLowerCase();
  const { data: created, error: createError } = await supabaseAdmin.auth.admin.createUser({
    email,
    password: input.password,
    email_confirm: true,
    user_metadata: { full_name: input.fullName },
  });
  if (createError || !created.user) {
    const message = /already|registered|exists/i.test(createError?.message ?? "")
      ? "An account with that email already exists."
      : "Could not create the account.";
    return c.json({ error: message }, 400);
  }

  const user = created.user;
  const saved = await saveEmployee(user, c.get("userId"), {
    fullName: input.fullName,
    email,
    mobile: blankToNull(input.mobile),
    department: input.department,
    gender: blankToNull(input.gender),
    address: blankToNull(input.address),
    role: input.role,
  });
  if ("error" in saved) {
    await supabaseAdmin.auth.admin.deleteUser(user.id);
    return c.json({ error: saved.error }, 500);
  }
  return c.json({ employee: saved.employee }, 201);
});

employees.patch("/:id", async (c) => {
  const id = c.req.param("id");
  const parsed = updateEmployeeSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);

  const existing = await findEmployee(id);
  if (!existing) return c.json({ error: "Employee not found." }, 404);

  const input = parsed.data;
  if (!isDepartment(input.department) && input.department !== existing.department) {
    return c.json({ error: "Choose a department." }, 400);
  }
  const roleChange = await setRole(c.get("userId"), id, input.role);
  if (roleChange) return c.json({ error: roleChange }, 400);

  const { error: profileError } = await supabaseAdmin
    .from("profiles")
    .update({ full_name: input.fullName })
    .eq("id", id);
  if (profileError) return c.json({ error: "Could not update the profile." }, 500);

  const { error } = await supabaseAdmin
    .from("employees")
    .update({
      full_name: input.fullName,
      mobile: blankToNull(input.mobile),
      department: input.department,
      gender: blankToNull(input.gender),
      address: blankToNull(input.address),
    })
    .eq("id", id);
  if (error) return c.json({ error: "Could not update the employee." }, 500);

  const { error: metaError } = await supabaseAdmin.auth.admin.updateUserById(id, {
    user_metadata: { full_name: input.fullName },
  });
  if (metaError) return c.json({ error: "Could not update the account." }, 500);

  return c.json({
    employee: toEmployee(
      {
        ...existing,
        full_name: input.fullName,
        mobile: blankToNull(input.mobile),
        department: input.department,
        gender: blankToNull(input.gender),
        address: blankToNull(input.address),
      },
      input.role,
    ),
  });
});

employees.post("/:id/password", async (c) => {
  const id = c.req.param("id");
  const parsed = setPasswordSchema.safeParse(await readJson(c));
  if (!parsed.success) return c.json({ error: zodMessage(parsed.error) }, 400);

  const existing = await findEmployee(id);
  if (!existing) return c.json({ error: "Employee not found." }, 404);

  const problem = passwordProblem(parsed.data.password, existing.email);
  if (problem) return c.json({ error: problem }, 400);

  const { error } = await supabaseAdmin.auth.admin.updateUserById(id, {
    password: parsed.data.password,
  });
  if (error) return c.json({ error: "Could not update the password." }, 500);
  return c.json({ ok: true });
});

api.route("/api/counter", counterWorkspaceRoutes);
api.route("/api/dashboard", dashboardRoutes);
api.route("/api/employees", employees);
api.route("/api/product-groups", productGroupRoutes);
api.route("/api/products", productRoutes);
api.route("/api/customers", customerRoutes);
api.route("/api/inventory", inventoryRoutes);
api.route("/api/invoices", salesRoutes);
api.route("/api/reports", reportRoutes);
api.route("/api/stitching-orders", stitchingRoutes);
api.route("/api/settings", settingsRoutes);
api.route("/api/expenses", expenseRoutes);
api.route("/api/export-records", exportRecords);

async function readJson(c: { req: { json: () => Promise<unknown> } }): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

async function loadRoles() {
  const access = await supabaseAdmin.from("user_roles").select("user_id, role, login_enabled");
  const fallback =
    access.error?.code === "42703"
      ? await supabaseAdmin.from("user_roles").select("user_id, role")
      : null;
  const rows = fallback
    ? fallback.data?.map((row) => ({ ...row, login_enabled: true }))
    : access.data;
  if (!rows) return null;
  const entries = new Map<string, { role: AppRole; enabled: boolean }>();
  for (const row of rows) {
    const prior = entries.get(row.user_id);
    if (
      !prior ||
      (!prior.enabled && row.login_enabled) ||
      (prior.enabled === row.login_enabled && row.role === "admin")
    ) {
      entries.set(row.user_id, { role: row.role, enabled: row.login_enabled });
    }
  }
  return { available: !fallback, entries };
}

async function adminIds(): Promise<string[] | null> {
  const { data, error } = await supabaseAdmin
    .from("user_roles")
    .select("user_id")
    .eq("role", "admin");
  if (error) return null;
  return (data ?? []).map((row) => row.user_id);
}

async function setRole(actor: string, userId: string, role: AppRole): Promise<string | null> {
  if (actor === userId && role !== "admin") return "You cannot demote your own account.";
  const updated = await supabaseAdmin.rpc("shop_update_team_access", {
    actor,
    member: userId,
    next_role: role,
    access_action: null,
  });
  if (!updated.error) return null;
  if (updated.error.code !== "PGRST202")
    return updated.error.code === "PT409" ? updated.error.message : "Could not update access.";
  const schema = await supabaseAdmin.from("user_roles").select("login_enabled").limit(1);
  if (schema.error?.code !== "42703") return "Login controls need the database update.";
  const admins = await adminIds();
  if (!admins) return "Could not check access.";
  if (wouldRemoveLastAdmin(admins, userId, role)) return "The shop needs at least one admin.";

  const { error: deleteError } = await supabaseAdmin
    .from("user_roles")
    .delete()
    .eq("user_id", userId);
  if (deleteError) return "Could not update access.";
  const { error } = await supabaseAdmin.from("user_roles").insert({ user_id: userId, role });
  if (error) return "Could not update access.";
  return null;
}

async function findEmployee(id: string): Promise<EmployeeRow | null> {
  const { data, error } = await supabaseAdmin
    .from("employees")
    .select("id, full_name, email, mobile, department, gender, address, created_at")
    .eq("id", id)
    .maybeSingle();
  if (error || !data) return null;
  return data as EmployeeRow;
}

async function saveEmployee(
  user: User,
  actor: string,
  input: {
    fullName: string;
    email: string;
    mobile: string | null;
    department: string;
    gender: string | null;
    address: string | null;
    role: AppRole;
  },
): Promise<{ employee: Employee } | { error: string }> {
  const { error: profileError } = await supabaseAdmin
    .from("profiles")
    .update({ full_name: input.fullName })
    .eq("id", user.id);
  if (profileError) return { error: "Could not save the profile." };

  const { error: insertError } = await supabaseAdmin.from("employees").insert({
    id: user.id,
    full_name: input.fullName,
    email: input.email,
    mobile: input.mobile,
    department: input.department,
    gender: input.gender,
    address: input.address,
  });
  if (insertError) return { error: "Could not save the employee." };

  if (input.role === "staff" || input.role === "master") {
    const access = await staffDb.from("staff_module_access").insert({
      user_id: user.id, module_keys: [], master_id: null,
    });
    if (access.error && !["42P01", "PGRST205"].includes(access.error.code))
      return { error: "Could not initialize staff access." };
  }
  const roleError = await setRole(actor, user.id, input.role);
  if (roleError) return { error: roleError };

  return {
    employee: toEmployee(
      {
        id: user.id,
        full_name: input.fullName,
        email: input.email,
        mobile: input.mobile,
        department: input.department,
        gender: input.gender,
        address: input.address,
        created_at: new Date().toISOString(),
      },
      input.role,
    ),
  };
}

function toEmployee(row: EmployeeRow, role: AppRole | null): Employee {
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    mobile: row.mobile,
    department: row.department,
    gender: row.gender,
    address: row.address,
    role,
    loginEnabled: role !== null,
    archivedAt: null,
  };
}

export { api };
