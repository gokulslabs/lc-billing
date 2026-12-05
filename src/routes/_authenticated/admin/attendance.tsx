import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { CalendarCheck, CheckCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useIsAdmin } from "@/hooks/use-is-admin";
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

type Staff = { id: string; full_name: string; department: string };
type Attendance = {
  employee_id: string;
  work_date: string;
  status: (typeof statuses)[number][0];
  check_in: string | null;
  check_out: string | null;
  note: string;
};
type Register = { staff: Staff[]; records: Attendance[] };

function AttendancePage() {
  const isAdmin = useIsAdmin();
  const [date, setDate] = useState(shopToday);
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
  const marked = staff.filter(({ id }) => byKey.has(`${id}:${date}`)).length;
  return (
    <div className="mx-auto max-w-[100rem] space-y-5 p-4 md:p-8">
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
                    if (/^20\d{2}-\d{2}-\d{2}$/.test(e.target.value)) setDate(e.target.value);
                  }}
                  className="mt-1"
                />
              </label>
              <p className="pb-2 text-sm text-muted-foreground">
                {marked} of {staff.length} marked
              </p>
            </div>
            <Button
              disabled={!staff.length || marked === staff.length || mark.isPending}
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
              <section className="rounded-xl border bg-card">
                <h2 className="flex items-center gap-2 border-b p-4 font-semibold">
                  <CalendarCheck className="size-4" aria-hidden /> Daily attendance
                </h2>
                {staff.length ? (
                  staff.map((employee) => (
                    <AttendanceEditor
                      key={`${employee.id}:${date}`}
                      employee={employee}
                      day={date}
                      saved={byKey.get(`${employee.id}:${date}`)}
                    />
                  ))
                ) : (
                  <p className="p-4 text-sm text-muted-foreground">No team members to mark.</p>
                )}
              </section>
              <section className="rounded-xl border bg-card">
                <h2 className="border-b p-4 font-semibold">Monthly register</h2>
                <div className="overflow-x-auto">
                  <table className="w-full min-w-max text-sm">
                    <thead>
                      <tr className="bg-muted/50">
                        <th scope="col" className="p-2 text-left">
                          Staff
                        </th>
                        {days.map((day) => (
                          <th scope="col" key={day} className="p-2">
                            <button
                              type="button"
                              className="underline-offset-2 hover:underline"
                              aria-label={`Open attendance for ${day}`}
                              onClick={() => setDate(day)}
                            >
                              {Number(day.slice(-2))}
                            </button>
                          </th>
                        ))}
                        {statuses.map(([key, label, short]) => (
                          <th scope="col" className="p-2" key={key} title={label}>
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
                            {result.map((status, i) => {
                              const detail = statuses.find(([key]) => key === status);
                              return (
                                <td key={days[i]} className="p-1 text-center">
                                  {detail ? (
                                    <span
                                      title={detail[1]}
                                      className={`inline-flex size-6 items-center justify-center rounded ${detail[3]}`}
                                    >
                                      {detail[2]}
                                    </span>
                                  ) : (
                                    <span className="text-muted-foreground">–</span>
                                  )}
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
                <p className="p-4 text-xs text-muted-foreground">
                  {statuses.map(([, label, short]) => `${short} = ${label}`).join(" · ")}
                </p>
              </section>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

function AttendanceEditor({
  employee,
  day,
  saved,
}: {
  employee: Staff;
  day: string;
  saved?: Attendance | undefined;
}) {
  const [draft, setDraft] = useState<{
    status: "" | Attendance["status"];
    checkIn: string;
    checkOut: string;
    note: string;
  } | null>(null);
  const values = draft ?? {
    status: saved?.status ?? "",
    checkIn: saved?.check_in?.slice(0, 5) ?? "",
    checkOut: saved?.check_out?.slice(0, 5) ?? "",
    note: saved?.note ?? "",
  };
  const queryClient = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      apiFetch("/api/counter/attendance", {
        method: "PUT",
        body: JSON.stringify({
          employeeId: employee.id,
          date: day,
          ...values,
          checkIn: values.checkIn || null,
          checkOut: values.checkOut || null,
        }),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["attendance"] });
      setDraft(null);
    },
    onError: (error) => toast.error(error.message),
  });
  function submit(event: FormEvent) {
    event.preventDefault();
    if (values.status && draft && !save.isPending) save.mutate();
  }
  return (
    <form
      onSubmit={submit}
      className="grid items-end gap-3 border-b p-4 last:border-b-0 sm:grid-cols-2 xl:grid-cols-[1.3fr_1fr_1fr_1fr_1.4fr_auto]"
    >
      <div className="pb-1">
        <p className="text-sm font-semibold">{employee.full_name}</p>
        <p className="text-xs text-muted-foreground">{employee.department}</p>
      </div>
      <label className="text-xs">
        Status
        <select
          className="mt-1 block h-9 w-full rounded-md border bg-background px-2 text-sm"
          value={values.status}
          onChange={(e) => setDraft({ ...values, status: e.target.value as typeof values.status })}
        >
          <option value="">Unmarked</option>
          {statuses.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="text-xs">
        Check in
        <Input
          className="mt-1"
          type="time"
          value={values.checkIn}
          onChange={(e) => setDraft({ ...values, checkIn: e.target.value })}
        />
      </label>
      <label className="text-xs">
        Check out
        <Input
          className="mt-1"
          type="time"
          value={values.checkOut}
          onChange={(e) => setDraft({ ...values, checkOut: e.target.value })}
        />
      </label>
      <label className="text-xs">
        Note
        <Input
          className="mt-1"
          maxLength={500}
          value={values.note}
          onChange={(e) => setDraft({ ...values, note: e.target.value })}
        />
      </label>
      <Button type="submit" size="sm" disabled={!draft || !values.status || save.isPending}>
        {save.isPending ? "Saving…" : "Save"}
      </Button>
    </form>
  );
}
