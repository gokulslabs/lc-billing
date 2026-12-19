import { useEffect, useState, type ReactNode } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, KeyRound, Pencil, Plus, Search, ShieldCheck } from "lucide-react";
import { MODULES } from "@/lib/modules";
import { DEFAULT_STAFF_MODULES, MODULE_KEYS, type MasterOption, type ModuleKey } from "@/lib/staff-access";
import { useAuth } from "@/hooks/use-auth";
import { Switch } from "@/components/ui/switch";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import {
  APP_ROLES,
  DEPARTMENTS,
  GENDERS,
  departmentLabel,
  genderLabel,
  roleLabel,
  type AppRole,
  type Employee,
  type Gender,
} from "@/lib/employees";
import { Badge } from "@/components/ui/badge";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { ListFooter } from "@/components/app/ListFooter";
import { PAGE_SIZE } from "@/lib/paging";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

export const Route = createFileRoute("/_authenticated/admin/employees")({
  head: () => ({
    meta: [
      { title: "Team — Ladies Collections" },
      { name: "description", content: "Add staff and grant access for Ladies Collections." },
    ],
  }),
  component: EmployeesPage,
});

type Draft = {
  fullName: string;
  email: string;
  password: string;
  mobile: string;
  department: string;
  gender: Gender | "";
  address: string;
  role: AppRole;
};

const emptyDraft: Draft = {
  fullName: "",
  email: "",
  password: "",
  mobile: "",
  department: "",
  gender: "",
  address: "",
  role: "staff",
};

function EmployeesPage() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [archive, setArchive] = useState<Employee | null>(null);
  const [editor, setEditor] = useState<Employee | "new" | null>(null);
  const [passwordFor, setPasswordFor] = useState<Employee | null>(null);
  const [accessFor, setAccessFor] = useState<Employee | null>(null);
  const [sort, setSort] = useState<{
    key: "fullName" | "email" | "mobile";
    ascending: boolean;
  }>({
    key: "fullName",
    ascending: true,
  });
  const [page, setPage] = useState(1);

  const employees = useQuery({
    queryKey: ["employees"],
    retry: false,
    queryFn: () => apiFetch<{ employees: Employee[]; accessAvailable: boolean }>("/api/employees"),
  });

  const denied = employees.error instanceof Error && employees.error.message.includes("admin");
  const access = useMutation({
    mutationFn: ({ id, action }: { id: string; action: "allow" | "block" | "archive" }) =>
      apiFetch(`/api/employees/${id}/access`, {
        method: "PATCH",
        body: JSON.stringify({ action }),
      }),
    onSuccess: async (_, { action }) => {
      setArchive(null);
      toast.success(action === "archive" ? "Team member archived." : "Login access updated.");
      await Promise.all(
        ["employees", "attendance", "tailor-options"].map((key) =>
          queryClient.invalidateQueries({ queryKey: [key] }),
        ),
      );
    },
    onError: (error: Error) => toast.error(error.message),
  });
  const phrase = search.trim().toLowerCase();
  const rows = (employees.data?.employees ?? [])
    .filter(
      (member) =>
        (showArchived || !member.archivedAt) &&
        [
          member.fullName,
          member.email,
          member.mobile ?? "",
          departmentLabel(member.department),
          member.role ?? "",
        ].some((value) => value.toLowerCase().includes(phrase)),
    )
    .sort(
      (a, b) =>
        (sort.ascending ? 1 : -1) *
        (a[sort.key] ?? "").localeCompare(b[sort.key] ?? "", "en-IN", { numeric: true }),
    );
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / PAGE_SIZE)));
  const offset = (currentPage - 1) * PAGE_SIZE;
  const visible = rows.slice(offset, offset + PAGE_SIZE);

  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-5 p-4 md:p-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-semibold">Team</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Manage team members, departments, and login access.
          </p>
        </div>
        {!denied && (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" asChild>
              <Link to="/admin/attendance">Attendance</Link>
            </Button>
            <ExportExcelButton
              filename="employees"
              load={async () => [
                {
                  name: "Employees",
                  columns: ["Name", "Email", "Mobile", "Department", "Gender", "Address", "Access"],
                  rows: rows.map((employee) => [
                    employee.fullName,
                    employee.email,
                    employee.mobile ?? "",
                    employee.department,
                    employee.gender ?? "",
                    employee.address ?? "",
                    employee.role,
                  ]),
                },
              ]}
            />
            <Button onClick={() => setEditor("new")}>
              <Plus aria-hidden /> Add team member
            </Button>
          </div>
        )}
      </div>

      {employees.isLoading ? (
        <p className="text-sm text-muted-foreground">Loading…</p>
      ) : denied ? (
        <div className="rounded-2xl border border-border bg-card p-8 text-center">
          <h2 className="text-2xl font-semibold">Admins only</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Ask the shop owner to grant access changes.
          </p>
        </div>
      ) : employees.error ? (
        <p className="text-sm text-destructive">{employees.error.message}</p>
      ) : employees.data?.employees.length === 0 ? (
        <div className="rounded-2xl border border-border bg-card p-8 text-center">
          <h2 className="text-2xl font-semibold">No staff yet</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            Add the first employee. They sign in with the email and password you set here.
          </p>
        </div>
      ) : (
        <section aria-label="Team members" className="min-w-0 rounded-xl border bg-card">
          <div className="space-y-3 p-4">
            <h2 className="font-semibold">Team members</h2>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="relative w-full sm:max-w-sm">
                <Search
                  className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  aria-label="Search team"
                  placeholder="Search name, email, phone or department"
                  value={search}
                  onChange={(event) => {
                    setSearch(event.target.value);
                    setPage(1);
                  }}
                  className="pl-9"
                />
              </div>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={showArchived}
                  onChange={(event) => {
                    setShowArchived(event.target.checked);
                    setPage(1);
                  }}
                />{" "}
                Show archived
              </label>
              <span className="text-sm text-muted-foreground">
                {rows.length} {rows.length === 1 ? "record" : "records"}
              </span>
            </div>
            {employees.data?.accessAvailable === false ? (
              <p className="text-sm text-muted-foreground">
                Login controls need the team access database update.
              </p>
            ) : null}
            {!rows.length ? (
              <p className="text-sm text-muted-foreground">No team members match these filters.</p>
            ) : null}
          </div>
          <Table>
            <TableHeader className="bg-muted/40">
              <TableRow>
                {(
                  [
                    ["fullName", "Name"],
                    ["email", "Email"],
                    ["mobile", "Phone"],
                  ] as const
                ).map(([key, label]) => (
                  <TableHead
                    key={key}
                    aria-sort={
                      sort.key === key ? (sort.ascending ? "ascending" : "descending") : undefined
                    }
                  >
                    <button
                      type="button"
                      className="cursor-pointer hover:underline"
                      onClick={() => {
                        setSort({ key, ascending: sort.key !== key || !sort.ascending });
                        setPage(1);
                      }}
                    >
                      {label}{" "}
                      <span aria-hidden="true">
                        {sort.key === key ? (sort.ascending ? "↑" : "↓") : "↕"}
                      </span>
                    </button>
                  </TableHead>
                ))}
                <TableHead>Role</TableHead>
                <TableHead>Login access</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((employee) => {
                const isYou = employee.id === user?.id;
                const archived = Boolean(employee.archivedAt);
                return (
                  <TableRow key={employee.id}>
                    <TableCell>
                      <p className="font-medium">{employee.fullName}</p>
                      <p className="text-xs text-muted-foreground">
                        {[isYou ? "You" : "", departmentLabel(employee.department)]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </TableCell>
                    <TableCell>{employee.email || "—"}</TableCell>
                    <TableCell className="whitespace-nowrap">{employee.mobile || "—"}</TableCell>
                    <TableCell>
                      <Badge variant={employee.role === "admin" ? "default" : "secondary"}>
                        {employee.role ? roleLabel(employee.role) : "Unassigned"}
                      </Badge>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2 whitespace-nowrap">
                        <Switch
                          aria-label={`Login access for ${employee.fullName}`}
                          checked={employee.loginEnabled && !archived}
                          className="data-[state=checked]:bg-emerald-600"
                          disabled={
                            isYou ||
                            archived ||
                            !employee.role ||
                            !employees.data?.accessAvailable ||
                            access.isPending
                          }
                          onCheckedChange={(checked) => {
                            if (
                              !checked &&
                              !window.confirm(`Block shop access for ${employee.fullName}?`)
                            )
                              return;
                            access.mutate({ id: employee.id, action: checked ? "allow" : "block" });
                          }}
                        />
                        <span className="text-xs">
                          {archived ? "Archived" : employee.loginEnabled ? "Allowed" : "Blocked"}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className="flex justify-end">
                        {!archived ? (
                          <>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              title="Edit member"
                              aria-label={`Edit ${employee.fullName}`}
                              onClick={() => setEditor(employee)}
                            >
                              <Pencil aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              title="Set module access"
                              aria-label={`Set module access for ${employee.fullName}`}
                              disabled={employee.role === "admin" || !employee.role || !employees.data?.accessAvailable}
                              onClick={() => setAccessFor(employee)}
                            >
                              <ShieldCheck aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon"
                              title="Set password"
                              aria-label={`Set password for ${employee.fullName}`}
                              onClick={() => setPasswordFor(employee)}
                            >
                              <KeyRound aria-hidden />
                            </Button>
                            {!isYou && employees.data?.accessAvailable ? (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                title="Archive member"
                                aria-label={`Archive ${employee.fullName}`}
                                onClick={() => setArchive(employee)}
                              >
                                <Archive aria-hidden />
                              </Button>
                            ) : null}
                          </>
                        ) : null}
                      </div>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
          <div className="p-4">
            <ListFooter
              page={currentPage}
              total={rows.length}
              shown={visible.length}
              onPage={setPage}
            />
          </div>
        </section>
      )}
      <Dialog
        open={archive !== null}
        onOpenChange={(open) => {
          if (!open && !access.isPending) setArchive(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Archive team member?</DialogTitle>
            <DialogDescription>
              {archive?.fullName} will lose shop access. Their attendance and order history will be
              kept.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={access.isPending}
              onClick={() => setArchive(null)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              disabled={access.isPending}
              onClick={() => {
                if (archive) access.mutate({ id: archive.id, action: "archive" });
              }}
            >
              Archive member
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <EmployeeDialog
        open={editor !== null}
        employee={editor === "new" ? null : editor}
        isYou={typeof editor === "object" && editor?.id === user?.id}
        onOpenChange={(open) => {
          if (!open) setEditor(null);
        }}
        onSaved={() => {
          setEditor(null);
          void queryClient.invalidateQueries({ queryKey: ["employees"] });
        }}
      />
      <PasswordDialog
        employee={passwordFor}
        onOpenChange={(open) => {
          if (!open) setPasswordFor(null);
        }}
      />
      <StaffModulesDialog employee={accessFor} onClose={() => setAccessFor(null)} />
    </div>
  );
}

function StaffModulesDialog({ employee, onClose }: { employee: Employee | null; onClose: () => void }) {
  const client = useQueryClient();
  const [keys, setKeys] = useState<ModuleKey[]>([]);
  const [master, setMaster] = useState("general");
  const access = useQuery({
    queryKey: ["employee-modules", employee?.id],
    enabled: Boolean(employee),
    queryFn: () => apiFetch<{
      access: { module_keys: ModuleKey[]; master_id: string | null } | null;
      masters: MasterOption[];
    }>(`/api/employees/${employee!.id}/modules`),
  });
  useEffect(() => {
    if (!access.data) return;
    setKeys(access.data.access?.module_keys ?? [...DEFAULT_STAFF_MODULES]);
    setMaster(employee?.role === "master" ? (access.data.access?.master_id ?? "unassigned") : "general");
  }, [access.data, employee?.role]);
  const save = useMutation({
    mutationFn: () => apiFetch(`/api/employees/${employee!.id}/modules`, {
      method: "PATCH",
      body: JSON.stringify({
        moduleKeys: employee?.role === "master" ? ["stitching"] : keys,
        masterId: employee?.role === "master" ? master : null,
      }),
    }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["employee-modules", employee?.id] });
      await client.invalidateQueries({ queryKey: ["my-access"] });
      toast.success("Module access saved.");
      onClose();
    },
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <Dialog open={Boolean(employee)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Module access</DialogTitle>
          <DialogDescription>Choose what {employee?.fullName} can access.</DialogDescription>
        </DialogHeader>
        {access.isPending ? <p>Loading access…</p> : access.error ? <p>{access.error.message}</p> : (
          <div className="space-y-4">
            <div className="space-y-2">
              {employee?.role === "master" && <>
                <Label>Master</Label>
                <Select value={master} onValueChange={setMaster}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unassigned" disabled>Choose a master</SelectItem>
                    {access.data?.masters.map((item) => (
                      <SelectItem key={item.id} value={item.id}>{item.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </>}
            </div>
            {employee?.role === "master" ? (
              <p className="text-sm text-muted-foreground">This master can see and update the status of their assigned tailoring orders only.</p>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                {MODULES.filter((item) => item.key !== "employees" && MODULE_KEYS.some(key => key === item.key)).map((item) => (
                  <label key={item.key} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={keys.includes(item.key as ModuleKey)}
                      onChange={(event) => setKeys((previous) => event.target.checked
                        ? [...previous, item.key as ModuleKey]
                        : previous.filter((key) => key !== item.key))} />
                    {item.label}
                  </label>
                ))}
              </div>
            )}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!access.data || save.isPending || (employee?.role === "master" && master === "unassigned")} onClick={() => save.mutate()}>Save access</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EmployeeDialog({
  open,
  employee,
  isYou,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  employee: Employee | null;
  isYou: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [draft, setDraft] = useState<Draft>(emptyDraft);

  useEffect(() => {
    if (!open) return;
    setDraft(
      employee
        ? {
            fullName: employee.fullName,
            email: employee.email,
            password: "",
            mobile: employee.mobile ?? "",
            department: employee.department,
            gender:
              employee.gender === "MALE" || employee.gender === "FEMALE" ? employee.gender : "",
            address: employee.address ?? "",
            role: employee.role ?? "staff",
          }
        : emptyDraft,
    );
  }, [open, employee]);

  const save = useMutation({
    mutationFn: async () => {
      if (!draft.department) throw new Error("Choose a department.");
      const department = draft.department;
      if (employee) {
        await apiFetch(`/api/employees/${employee.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            fullName: draft.fullName,
            mobile: draft.mobile,
            department,
            gender: draft.gender,
            address: draft.address,
            role: draft.role,
          }),
        });
        return;
      }
      await apiFetch("/api/employees", {
        method: "POST",
        body: JSON.stringify({ ...draft, department }),
      });
    },
    onSuccess: () => {
      toast.success(employee ? "Employee updated." : "Employee added.");
      onSaved();
    },
    onError: (error: Error) => toast.error(error.message),
  });

  const departmentOptions =
    draft.department && !(DEPARTMENTS as readonly string[]).includes(draft.department)
      ? [draft.department, ...DEPARTMENTS]
      : DEPARTMENTS;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{employee ? "Edit team member" : "Add team member"}</DialogTitle>
          <DialogDescription>
            {employee
              ? "Update the job and access. Email stays the sign-in name."
              : "They sign in with this email and password."}
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <Field label="Full name" id="fullName">
            <Input
              id="fullName"
              value={draft.fullName}
              onChange={(event) => setDraft({ ...draft, fullName: event.target.value })}
              required
              maxLength={80}
            />
          </Field>
          <Field label="Email" id="email">
            <Input
              id="email"
              type="email"
              value={draft.email}
              onChange={(event) => setDraft({ ...draft, email: event.target.value })}
              required
              disabled={!!employee}
            />
          </Field>
          {!employee && (
            <Field label="Password" id="password">
              <Input
                id="password"
                type="password"
                autoComplete="new-password"
                value={draft.password}
                onChange={(event) => setDraft({ ...draft, password: event.target.value })}
                required
              />
              <p className="text-xs text-muted-foreground">
                At least 6 characters with letters and numbers. Never a phone number.
              </p>
            </Field>
          )}
          <Field label="Mobile" id="mobile">
            <Input
              id="mobile"
              value={draft.mobile}
              onChange={(event) => setDraft({ ...draft, mobile: event.target.value })}
              maxLength={20}
            />
          </Field>
          <Field label="Department" id="department">
            <Select
              {...(draft.department ? { value: draft.department } : {})}
              onValueChange={(value) => setDraft({ ...draft, department: value })}
            >
              <SelectTrigger id="department">
                <SelectValue placeholder="Choose" />
              </SelectTrigger>
              <SelectContent>
                {departmentOptions.map((department) => (
                  <SelectItem key={department} value={department}>
                    {departmentLabel(department)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Gender" id="gender">
            <Select
              value={draft.gender || "unset"}
              onValueChange={(value) =>
                setDraft({ ...draft, gender: value === "unset" ? "" : (value as Gender) })
              }
            >
              <SelectTrigger id="gender">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="unset">Not set</SelectItem>
                {GENDERS.map((gender) => (
                  <SelectItem key={gender} value={gender}>
                    {genderLabel(gender)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Address" id="address">
            <Textarea
              id="address"
              value={draft.address}
              onChange={(event) => setDraft({ ...draft, address: event.target.value })}
              maxLength={300}
            />
          </Field>
          <Field label="Access" id="role">
            <Select
              value={draft.role}
              disabled={isYou}
              onValueChange={(value) => setDraft({ ...draft, role: value as AppRole })}
            >
              <SelectTrigger id="role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {APP_ROLES.map((role) => (
                  <SelectItem key={role} value={role}>
                    {roleLabel(role)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <DialogFooter>
            <Button type="submit" className="rounded-full" disabled={save.isPending}>
              {save.isPending ? "Saving…" : employee ? "Save" : "Add team member"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function PasswordDialog({
  employee,
  onOpenChange,
}: {
  employee: Employee | null;
  onOpenChange: (open: boolean) => void;
}) {
  const [password, setPassword] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      if (!employee) return;
      await apiFetch(`/api/employees/${employee.id}/password`, {
        method: "POST",
        body: JSON.stringify({ password }),
      });
    },
    onSuccess: () => {
      toast.success("Password updated.");
      setPassword("");
      onOpenChange(false);
    },
    onError: (error: Error) => toast.error(error.message),
  });

  return (
    <Dialog
      open={!!employee}
      onOpenChange={(open) => {
        if (!open) setPassword("");
        onOpenChange(open);
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Set a new password</DialogTitle>
          <DialogDescription>{employee ? `For ${employee.fullName}.` : ""}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <Field label="New password" id="new-password">
            <Input
              id="new-password"
              type="password"
              autoComplete="new-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              required
            />
            <p className="text-xs text-muted-foreground">
              At least 6 characters with letters and numbers. Never a phone number.
            </p>
          </Field>
          <DialogFooter>
            <Button type="submit" className="rounded-full" disabled={save.isPending}>
              {save.isPending ? "Saving…" : "Update password"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Field({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}
