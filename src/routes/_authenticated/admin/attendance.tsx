import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type FormEvent } from "react";
import { CalendarCheck, CheckCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { departmentLabel } from "@/lib/employees";
import { useUnsavedWork } from "@/hooks/use-unsaved-work";
import { apiFetch } from "@/lib/api";
import { shopToday } from "@/lib/sales";
import { toast } from "sonner";

export const Route = createFileRoute("/_authenticated/admin/attendance")({
  head: () => ({ meta: [{ title: "Attendance — Ladies Collections" }] }),
  component: AttendancePage,
});

const statuses = [
  ["present", "Present", "P", "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"],
  ["half_day", "Half day", "H", "bg-amber-500/20 text-amber-800 dark:text-amber-200"],
  ["absent", "Absent", "A", "bg-rose-500/15 text-rose-700 dark:text-rose-300"],
  ["leave", "Leave", "L", "bg-violet-500/15 text-violet-700 dark:text-violet-300"],
] as const;

type Staff = { id: string; full_name: string; department: string; archived_at?: string | null };
type Attendance = {
  employee_id: string;
  work_date: string;
  status: (typeof statuses)[number][0];
  check_in: string | null;
  check_out: string | null;
  note: string;
};
type Register = { staff: Staff[]; records: Attendance[] };

const registerDate = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "full",
  timeZone: "Asia/Kolkata",
});
const registerMonth = new Intl.DateTimeFormat("en-IN", {
  month: "long",
  year: "numeric",
  timeZone: "Asia/Kolkata",
});
const weekday = new Intl.DateTimeFormat("en-IN", { weekday: "narrow", timeZone: "Asia/Kolkata" });
const shopDate = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" });

function AttendancePage() {
  const isAdmin = useIsAdmin();
  const [date, setDate] = useState(shopToday);
  const daily = useRef<HTMLElement>(null);
  const [focusStaff, setFocusStaff] = useState<string | null>(null);
  const month = date.slice(0, 7);
  const queryClient = useQueryClient();
  const queryKey = ["attendance", month];
  const register = useQuery({
    queryKey,
    enabled: isAdmin,
    queryFn: () => apiFetch<Register>(`/api/counter/attendance?month=${month}`),
  });
  const mark = useMutation({
    mutationFn: (day: string) =>
      apiFetch("/api/counter/attendance/mark-present", {
        method: "POST",
        body: JSON.stringify({ date: day }),
      }),
    onSuccess: () => {
      toast.success("Unmarked staff marked present.");
      return queryClient.invalidateQueries({ queryKey: ["attendance"] });
    },
    onError: (error) => toast.error(error.message),
  });
  const [year, m] = month.split("-").map(Number);
  const days = Array.from(
    { length: new Date(Date.UTC(year!, m!, 0)).getUTCDate() },
    (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`,
  );
  const staff = register.data?.staff ?? [];
  const rows = register.data?.records ?? [];
  const byKey = new Map(rows.map((row) => [`${row.employee_id}:${row.work_date}`, row]));
  const active = staff.filter(
    ({ archived_at }) => !archived_at || date < shopDate.format(new Date(archived_at)),
  );
  const marked = active.filter(({ id }) => byKey.has(`${id}:${date}`)).length;
  function openDay(day: string, employeeId: string | null = null) {
    setDate(day);
    setFocusStaff(employeeId);
    requestAnimationFrame(() => {
      if (!employeeId) return;
      const row = document.getElementById(`attendance-${employeeId}`);
      (row ?? daily.current)?.scrollIntoView({ block: "nearest" });
      row?.focus({ preventScroll: true });
    });
  }
  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-5 p-4 md:p-8">
      <div>
        <h1 className="font-semibold">Staff attendance</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Mark each shift and review the monthly register.
        </p>
      </div>
      {!isAdmin ? (
        <p role="status">Attendance is available to admins.</p>
      ) : (
        <>
          <section className="flex flex-wrap items-end justify-between gap-3 rounded-xl border bg-card p-4">
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-sm font-medium" htmlFor="attendance-date">
                Date
                <Input
                  id="attendance-date"
                  type="date"
                  value={date}
                  onChange={(e) => {
                    if (/^20\d{2}-\d{2}-\d{2}$/.test(e.target.value)) openDay(e.target.value);
                  }}
                  className="mt-1"
                />
              </label>
              <div className="pb-1">
                <p className="text-sm font-semibold">{registerDate.format(new Date(date))}</p>
                <p className="text-xs text-muted-foreground">
                  {marked} of {active.length} marked{date === shopToday() ? " · Today" : ""}
                </p>
              </div>
            </div>
            <Button
              disabled={!active.length || marked === active.length || mark.isPending}
              onClick={() => mark.mutate(date)}
            >
              <CheckCheck aria-hidden /> {mark.isPending ? "Marking…" : "Mark unmarked present"}
            </Button>
          </section>
          {register.isLoading ? <p role="status">Loading attendance…</p> : null}
          {register.error ? (
            <p role="alert" className="text-destructive">
              {register.error.message}
            </p>
          ) : null}
          {register.data ? (
            <>
              <section ref={daily} className="min-w-0 rounded-xl border bg-card">
                <div className="border-b p-4">
                  <h2 className="flex items-center gap-2 font-semibold">
                    <CalendarCheck className="size-4" aria-hidden /> Mark attendance
                  </h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    Choose a status. Times and notes save when you leave the field.
                  </p>
                </div>
                {active.length ? (
                  active.map((employee) => (
                    <AttendanceEditor
                      key={`${employee.id}:${date}`}
                      employee={employee}
                      day={date}
                      highlighted={focusStaff === employee.id}
                      saved={byKey.get(`${employee.id}:${date}`)}
                    />
                  ))
                ) : (
                  <p className="p-4 text-sm text-muted-foreground">No team members to mark.</p>
                )}
              </section>
              <section className="min-w-0 rounded-xl border bg-card">
                <div className="border-b p-4">
                  <h2 className="font-semibold">Monthly register</h2>
                  <p className="mt-1 text-sm text-muted-foreground">
                    {registerMonth.format(new Date(date))} · Select a day to open attendance
                  </p>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-max text-sm">
                    <thead>
                      <tr className="bg-muted/50">
                        <th scope="col" className="p-2 text-left">
                          Staff
                        </th>
                        {days.map((day) => (
                          <th
                            scope="col"
                            key={day}
                            className={day === date ? "bg-primary/10 px-0.5 py-2" : "px-0.5 py-2"}
                          >
                            <button
                              type="button"
                              className="underline-offset-2 hover:underline"
                              aria-label={`Open attendance for ${day}`}
                              aria-pressed={date === day}
                              onClick={() => openDay(day)}
                            >
                              <span className="block text-xs font-normal text-muted-foreground">
                                {weekday.format(new Date(day))}
                              </span>
                              {Number(day.slice(-2))}
                            </button>
                          </th>
                        ))}
                        {statuses.map(([key, label, short]) => (
                          <th scope="col" className="min-w-6 px-1 py-2" key={key} title={label}>
                            {short}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {staff.map((employee) => {
                        const result = days.map(
                          (day) => byKey.get(`${employee.id}:${day}`)?.status,
                        );
                        return (
                          <tr key={employee.id} className="border-t">
                            <th scope="row" className="whitespace-nowrap p-2 text-left font-medium">
                              {employee.full_name}
                            </th>
                            {days.map((day, index) => {
                              const detail = statuses.find(([key]) => key === result[index]);
                              const selectable =
                                !employee.archived_at ||
                                day < shopDate.format(new Date(employee.archived_at));
                              return (
                                <td
                                  key={day}
                                  className={
                                    date === day
                                      ? "bg-primary/10 px-0.5 py-1 text-center"
                                      : "px-0.5 py-1 text-center"
                                  }
                                >
                                  <button
                                    type="button"
                                    disabled={!selectable}
                                    aria-label={`${employee.full_name}, ${day}, ${detail?.[1] ?? "Unmarked"}`}
                                    className={`inline-flex size-6 items-center justify-center rounded hover:ring-1 hover:ring-primary ${detail?.[3] ?? "text-muted-foreground"} ${!selectable ? "opacity-50" : ""}`}
                                    onClick={() => openDay(day, employee.id)}
                                  >
                                    {detail?.[2] ?? "·"}
                                  </button>
                                </td>
                              );
                            })}
                            {statuses.map(([key]) => (
                              <td key={key} className="text-center">
                                {result.filter((status) => status === key).length}
                              </td>
                            ))}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <div className="flex flex-wrap gap-3 border-t p-4 text-xs">
                  {statuses.map(([key, label, short, color]) => (
                    <span key={key} className="flex items-center gap-1">
                      <span className={`rounded px-1.5 py-0.5 font-semibold ${color}`}>
                        {short}
                      </span>
                      {label}
                    </span>
                  ))}
                </div>
              </section>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

type AttendanceValues = {
  status: "" | Attendance["status"];
  checkIn: string;
  checkOut: string;
  note: string;
};

function AttendanceEditor({
  employee,
  day,
  saved,
  highlighted,
}: {
  employee: Staff;
  day: string;
  saved?: Attendance | undefined;
  highlighted: boolean;
}) {
  const [draft, setDraft] = useState<AttendanceValues | null>(null);
  const pending = useRef(false);
  const values = draft ?? {
    status: saved?.status ?? "",
    checkIn: saved?.check_in?.slice(0, 5) ?? "",
    checkOut: saved?.check_out?.slice(0, 5) ?? "",
    note: saved?.note ?? "",
  };
  useUnsavedWork(`attendance-${employee.id}-${day}`, draft !== null);
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: (next: AttendanceValues) =>
      apiFetch("/api/counter/attendance", {
        method: "PUT",
        body: JSON.stringify({
          employeeId: employee.id,
          date: day,
          ...next,
          checkIn: next.checkIn || null,
          checkOut: next.checkOut || null,
        }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["attendance"] });
      setDraft(null);
    },
    onSettled: () => {
      pending.current = false;
    },
  });
  function commit(next: AttendanceValues) {
    if (!next.status || pending.current) return;
    pending.current = true;
    setDraft(next);
    save.mutate(next);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (draft) commit(draft);
  }
  const initials = employee.full_name
    .trim()
    .split(/\s+/)
    .slice(0, 2)
    .map((part) => part[0])
    .join("")
    .toUpperCase();

  return (
    <form
      id={`attendance-${employee.id}`}
      tabIndex={-1}
      onSubmit={submit}
      className={`border-b p-4 last:border-b-0 ${highlighted ? "bg-primary/5" : ""}`}
    >
      <fieldset
        disabled={save.isPending}
        className="grid min-w-0 items-end gap-3 sm:grid-cols-2 xl:grid-cols-[1fr_1.8fr_0.8fr_0.8fr_1fr]"
      >
        <div className="flex items-center gap-2">
          <span
            className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary"
            aria-hidden
          >
            {initials}
          </span>
          <div>
            <p className="text-sm font-semibold">{employee.full_name}</p>
            <p className="text-xs text-muted-foreground">{departmentLabel(employee.department)}</p>
          </div>
        </div>
        <div className="space-y-1" role="group" aria-label={`Status for ${employee.full_name}`}>
          <p className="text-xs text-muted-foreground">Status</p>
          <div className="flex flex-wrap gap-1">
            {statuses.map(([key, label, , color]) => (
              <Button
                key={key}
                type="button"
                size="sm"
                variant="outline"
                aria-pressed={values.status === key}
                className={`rounded-full px-2 ${values.status === key ? color : ""}`}
                onClick={() => commit({ ...values, status: key })}
              >
                {label}
              </Button>
            ))}
          </div>
        </div>
        <label className="min-w-0 text-xs">
          Check-in
          <Input
            className="mt-1"
            aria-label={`Check-in for ${employee.full_name}`}
            type="time"
            value={values.checkIn}
            onChange={(e) => setDraft({ ...values, checkIn: e.target.value })}
            onBlur={() => {
              if (draft) commit(draft);
            }}
          />
        </label>
        <label className="min-w-0 text-xs">
          Check-out
          <Input
            className="mt-1"
            aria-label={`Check-out for ${employee.full_name}`}
            type="time"
            value={values.checkOut}
            onChange={(e) => setDraft({ ...values, checkOut: e.target.value })}
            onBlur={() => {
              if (draft) commit(draft);
            }}
          />
        </label>
        <label className="min-w-0 text-xs">
          Note
          <Input
            className="mt-1"
            aria-label={`Note for ${employee.full_name}`}
            placeholder="Note"
            maxLength={500}
            value={values.note}
            onChange={(e) => setDraft({ ...values, note: e.target.value })}
            onBlur={() => {
              if (draft) commit(draft);
            }}
          />
        </label>
      </fieldset>
      {save.isPending ? (
        <p className="mt-2 text-xs text-muted-foreground" role="status">
          Saving…
        </p>
      ) : null}
      {save.error ? (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <p className="text-xs text-destructive" role="alert">
            {save.error.message}
          </p>
          <Button type="submit" size="sm" variant="outline">
            Retry
          </Button>
        </div>
      ) : null}
      {draft && !values.status ? (
        <p className="mt-2 text-xs text-muted-foreground">Choose a status to save these details.</p>
      ) : null}
    </form>
  );
}
