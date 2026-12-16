import { Hono } from "hono";
import { z } from "zod";
import { supabaseAdmin } from "@/integrations/supabase/client.server";
import { loadStaffAccess } from "@/server/staff-access";
import { readAll } from "@/server/read-all";

type Env = { Variables: { userId: string } };

const management = new Hono<Env>();
management.use("*", async (c, next) => {
  const access = await loadStaffAccess(c.get("userId"));
  const module = c.req.path.includes("/campaigns") ? "whatsapp" : "attendance";
  if (!access || (!access.isAdmin && (access.masterId || !access.moduleKeys.includes(module))))
    return c.json({ error: "Access denied." }, 403);
  return next();
});

const monthSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
const dateSchema = z.iso.date();
const timeSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
  .nullable();
const attendanceSchema = z.object({
  date: dateSchema,
  employeeId: z.uuid(),
  status: z.enum(["present", "half_day", "absent", "leave"]),
  checkIn: timeSchema,
  checkOut: timeSchema,
  note: z.string().trim().max(500),
});
const campaignSchema = z.object({
  title: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(2000),
});

async function attendanceStaff() {
  function list() {
    return supabaseAdmin
      .from("employees")
      .select("id,full_name,department,archived_at")
      .order("full_name")
      .order("id");
  }
  const hasArchive = await list().limit(1);
  if (!hasArchive.error) {
    const result = await readAll((from, to) => list().range(from, to));
    return result && !result.truncated ? result.rows : null;
  }
  if (hasArchive.error.code !== "42703") return null;
  const result = await readAll((from, to) =>
    supabaseAdmin
      .from("employees")
      .select("id,full_name,department")
      .order("full_name")
      .order("id")
      .range(from, to),
  );
  return result && !result.truncated
    ? result.rows.map((row) => ({ ...row, archived_at: null }))
    : null;
}

function activeOn(archivedAt: string | null, day: string) {
  return (
    !archivedAt ||
    day <
      new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(archivedAt))
  );
}

management.get("/attendance", async (c) => {
  const month = monthSchema.safeParse(c.req.query("month"));
  if (!month.success) return c.json({ error: "Choose an attendance month." }, 400);
  const [year, number] = month.data.split("-").map(Number);
  const from = month.data + "-01";
  const to = new Date(Date.UTC(year!, number!, 1)).toISOString().slice(0, 10);
  const [staff, records] = await Promise.all([
    attendanceStaff(),
    readAll((start, end) =>
      supabaseAdmin
        .from("staff_attendance")
        .select("employee_id,work_date,status,check_in,check_out,note")
        .gte("work_date", from)
        .lt("work_date", to)
        .order("employee_id")
        .order("work_date")
        .range(start, end),
    ),
  ]);
  if (!staff || !records) return c.json({ error: "Could not load the attendance register." }, 500);
  const recordedIds = new Set(records.rows.map((row) => row.employee_id));
  return c.json({
    staff: staff.filter(
      (member) => activeOn(member.archived_at, from) || recordedIds.has(member.id),
    ),
    records: records.rows,
  });
});

management.put("/attendance", async (c) => {
  const result = attendanceSchema.safeParse(await c.req.json().catch(() => null));
  if (!result.success) return c.json({ error: "Check the attendance fields." }, 400);
  const { date, employeeId, status, checkIn, checkOut, note } = result.data;
  const { error } = await supabaseAdmin.from("staff_attendance").upsert(
    {
      employee_id: employeeId,
      work_date: date,
      status,
      check_in: checkIn,
      check_out: checkOut,
      note,
      updated_by: c.get("userId"),
      updated_at: new Date().toISOString(),
    },
    { onConflict: "employee_id,work_date" },
  );
  if (error) return c.json({ error: "Could not save attendance." }, 500);
  return c.json({ ok: true });
});

management.post("/attendance/mark-present", async (c) => {
  const result = z.object({ date: dateSchema }).safeParse(await c.req.json().catch(() => null));
  if (!result.success) return c.json({ error: "Choose an attendance date." }, 400);
  const staff = await attendanceStaff();
  if (!staff) return c.json({ error: "Could not load the team." }, 500);
  const active = staff.filter((member) => activeOn(member.archived_at, result.data.date));
  if (active.length) {
    const { error } = await supabaseAdmin.from("staff_attendance").upsert(
      active.map(({ id }) => ({
        employee_id: id,
        work_date: result.data.date,
        status: "present",
        check_in: null,
        check_out: null,
        note: "",
        updated_by: c.get("userId"),
      })),
      { onConflict: "employee_id,work_date", ignoreDuplicates: true },
    );
    if (error) return c.json({ error: "Could not mark attendance." }, 500);
  }
  return c.json({ ok: true });
});

management.get("/campaigns", async (c) => {
  const options = await readAll((from, to) =>
    supabaseAdmin
      .from("whatsapp_campaigns")
      .select("id,title,message,updated_at")
      .order("updated_at", { ascending: false })
      .order("id")
      .range(from, to),
  );
  if (!options) return c.json({ error: "Could not load campaign drafts." }, 500);
  return c.json({ campaigns: options.rows });
});

management.post("/campaigns", async (c) => {
  const draft = campaignSchema.safeParse(await c.req.json().catch(() => null));
  if (!draft.success) return c.json({ error: "Enter a title and message within the limits." }, 400);
  const { error } = await supabaseAdmin
    .from("whatsapp_campaigns")
    .insert({ ...draft.data, created_by: c.get("userId") });
  if (error) return c.json({ error: "Could not save the campaign." }, 500);
  return c.json({ ok: true }, 201);
});

management.patch("/campaigns/:id", async (c) => {
  const id = z.uuid().safeParse(c.req.param("id"));
  const draft = campaignSchema.safeParse(await c.req.json().catch(() => null));
  if (!id.success || !draft.success) return c.json({ error: "Check the campaign details." }, 400);
  const { data, error } = await supabaseAdmin
    .from("whatsapp_campaigns")
    .update({ ...draft.data, updated_at: new Date().toISOString() })
    .eq("id", id.data)
    .select("id")
    .maybeSingle();
  if (error) return c.json({ error: "Could not save the campaign." }, 500);
  if (!data) return c.json({ error: "Campaign not found." }, 404);
  return c.json({ ok: true });
});

management.delete("/campaigns/:id", async (c) => {
  const id = z.uuid().safeParse(c.req.param("id"));
  if (!id.success) return c.json({ error: "Select a campaign." }, 400);
  const { data, error } = await supabaseAdmin
    .from("whatsapp_campaigns")
    .delete()
    .eq("id", id.data)
    .select("id")
    .maybeSingle();
  if (error) return c.json({ error: "Could not remove the campaign." }, 500);
  if (!data) return c.json({ error: "Campaign not found." }, 404);
  return c.json({ ok: true });
});

export { management as counterWorkspaceRoutes };
