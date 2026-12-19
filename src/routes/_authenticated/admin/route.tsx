import { useRef, type CSSProperties } from "react";
import {
  createFileRoute,
  Link,
  Outlet,
  Navigate,
  redirect,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import { BackButton } from "@/components/app/BackButton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Boxes,
  ChevronDown,
  ChevronRight,
  LogOut,
  Scissors,
  ShoppingBag,
  Users,
} from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { apiFetch } from "@/lib/api";
import { StaffAccessContext, useStaffAccess } from "@/hooks/use-staff-access";
import { useIdleLogout } from "@/hooks/use-idle-logout";
import { clearActivity, idleWarningText } from "@/lib/idle";
import { MODULE_GROUPS, MODULES, NESTED_MODULES } from "@/lib/modules";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { Logo } from "@/components/app/Logo";
import { ThemeToggle } from "@/components/app/ThemeToggle";
import { loadMasterExport } from "@/lib/master-export";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarRail,
  SidebarTrigger,
} from "@/components/ui/sidebar";

export const Route = createFileRoute("/_authenticated/admin")({
  ssr: false,
  beforeLoad: async () => {
    const { data } = await supabase.auth.getUser();
    if (!data.user) throw redirect({ to: "/admin-login" });
  },
  component: AuthenticatedLayout,
});

function AuthenticatedLayout() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { user } = useAuth();
  const staffAccess = useStaffAccess();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const signingOut = useRef(false);

  const { data: profile } = useQuery({
    queryKey: ["profile", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const userId = user?.id;
      if (!userId) return null;
      const { data } = await supabase
        .from("profiles")
        .select("full_name")
        .eq("id", userId)
        .maybeSingle();
      return data;
    },
  });
  const { data: roles, isLoading } = useQuery({
    queryKey: ["my-roles", user?.id],
    enabled: !!user,
    queryFn: async () => {
      const userId = user?.id;
      if (!userId) return [];
      const { data, error } = await supabase
        .from("user_roles")
        .select("role")
        .eq("user_id", userId);
      if (error) throw error;
      return data.map((r) => r.role);
    },
  });

  const store = useQuery({
    queryKey: ["online-access", user?.id],
    enabled:
      !!user && !!roles?.includes("staff") && !roles.includes("admin") && !roles.includes("master"),
    queryFn: () => apiFetch<{ role: string }>("/api/v1/staff/billing/session"),
    retry: false,
  });
  const online = !!store.data && !store.isError && !roles?.includes("master");

  async function signOut() {
    if (signingOut.current) return;
    signingOut.current = true;
    clearActivity();
    await queryClient.cancelQueries();
    queryClient.clear();
    try {
      await supabase.auth.signOut({ scope: "global" });
    } catch {
      await supabase.auth.signOut({ scope: "local" });
    }
    navigate({ to: "/admin-login", replace: true });
  }

  const idle = useIdleLogout(Boolean(user), signOut);

  if (isLoading || !user || staffAccess.isLoading || store.isLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-muted-foreground">
        Loading…
      </div>
    );
  }

  const idleWarning = idle.warning ? (
    <IdleWarning unsaved={idle.unsaved} onStay={idle.stay} />
  ) : null;

  if (
    !roles ||
    roles.length === 0 ||
    !staffAccess.data ||
    (!staffAccess.data.isAdmin && !staffAccess.data.moduleKeys.length && !online)
  ) {
    return (
      <main className="flex min-h-screen items-center justify-center bg-[image:var(--gradient-soft)] px-4">
        <div className="max-w-md rounded-3xl border border-border bg-card p-8 text-center shadow-[var(--shadow-soft)]">
          <div className="mb-6 flex justify-center">
            <Logo />
          </div>
          <h1 className="text-3xl font-semibold">Waiting for access</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            Your account ({user.email}) is created. The shop owner needs to give you access before
            you can open the app.
          </p>
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            <Button variant="outline" className="rounded-full" onClick={signOut}>
              Sign out
            </Button>
            <Button asChild variant="outline" className="rounded-full">
              <Link to="/admin-login">Switch account</Link>
            </Button>
          </div>
        </div>
        {idleWarning}
      </main>
    );
  }

  const isAdmin = roles.includes("admin");
  const allowed: string[] = [...staffAccess.data.moduleKeys, ...(online ? ["online-store"] : [])];
  const current = MODULES.find(
    ({ to }) => to && (pathname === to || pathname.startsWith(to + "/")),
  );
  if (!isAdmin && (!current || !allowed.includes(current.key as (typeof allowed)[number]))) {
    const first = MODULES.find(
      ({ key, to }) => to && allowed.includes(key as (typeof allowed)[number]),
    );
    if (first?.to) return <Navigate to={first.to} replace />;
  }
  const roleLabel = isAdmin ? "Admin" : roles.includes("master") ? "Master" : "Staff";
  const visibleGroups = MODULE_GROUPS.map(({ title, keys }) => ({
    title,
    keys: keys.filter((key) => key !== "online-store" && (isAdmin || allowed.includes(key as (typeof allowed)[number]))),
  })).filter(({ keys }) => keys.length > 0);
  const accountName = profile?.full_name?.trim() || roleLabel;
  const initials = accountName
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  const showBack = !["/admin/dashboard", "/admin/sales"].includes(pathname.replace(/\/$/, ""));
  const parent = Object.entries(NESTED_MODULES).find(
    ([path]) => pathname === path || pathname.startsWith(path + "/"),
  )?.[1];
  const currentModule = MODULES.find(
    ({ to }) => to && (pathname === to || pathname.startsWith(to + "/")),
  );
  const pageLabel = pathname.startsWith("/admin/reports/advanced-analytics")
    ? "Advanced Analytics"
    : currentModule?.key === "settings"
      ? "Tailoring settings"
      : (currentModule?.label ?? "Overview");

  return (
    <SidebarProvider
      defaultOpen
      className="counter-workspace"
      style={{ "--sidebar-width": "14.5rem", "--sidebar-width-icon": "3.5rem" } as CSSProperties}
    >
      {idleWarning}
      <Sidebar collapsible="icon" className="print:hidden">
        <SidebarHeader className="flex-row items-center border-b border-sidebar-border h-14 shrink-0 justify-center px-3 py-2">
          <div className="min-w-0 group-data-[collapsible=icon]:[&_.leading-none]:hidden">
            <Logo size="sm" />
          </div>
        </SidebarHeader>
        <SidebarContent
          closeOnLink
          className="gap-0 overflow-x-hidden py-1 group-data-[collapsible=icon]:overflow-y-auto"
        >
          {visibleGroups.map(({ title, keys }) => (
            <SidebarGroup
              key={title}
              className="shrink-0 px-2 py-1"
              style={{ flexGrow: keys.length }}
            >
              <SidebarGroupLabel className="h-6 px-2 text-[0.7rem] font-semibold uppercase tracking-wider group-data-[collapsible=icon]:hidden">
                {title}
              </SidebarGroupLabel>
              <SidebarGroupContent className="flex flex-1 flex-col">
                <SidebarMenu className="flex-1 gap-0.5">
                  {keys.map((key) => {
                    const item = MODULES.find((module) => module.key === key);
                    if (!item?.to) return null;
                    return (
                      <SidebarMenuItem key={key} className="flex flex-1 flex-col">
                        <SidebarMenuButton
                          asChild
                          tooltip={item.label}
                          isActive={parent?.to === item.to || currentModule?.to === item.to}
                          className="h-auto min-h-9 flex-1 gap-3 [@media(max-height:740px)]:min-h-8 rounded-md px-2.5 py-1 text-base [&>svg]:size-5 group-data-[collapsible=icon]:!h-auto group-data-[collapsible=icon]:!w-full group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:[&>span]:hidden"
                        >
                          <Link
                            to={item.to}
                            aria-label={item.label}
                            activeProps={{
                              className:
                                "bg-sidebar-accent font-semibold text-sidebar-accent-foreground",
                            }}
                          >
                            <item.icon />
                            <span>{item.label}</span>
                          </Link>
                        </SidebarMenuButton>
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </SidebarContent>
        <SidebarFooter className="shrink-0 gap-1.5 border-t border-sidebar-border p-2.5 group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:p-2">
          {isAdmin ? (
            <ExportExcelButton
              filename="ladies-collections"
              label="Export all data"
              className="w-full group-data-[collapsible=icon]:hidden"
              load={loadMasterExport}
            />
          ) : null}
          <ThemeToggle />
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      <SidebarInset className="counter-surface min-w-0 pb-[calc(4.25rem+env(safe-area-inset-bottom))] md:pb-0">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-card/95 px-3 print:hidden md:gap-3 md:px-5">
          <SidebarTrigger className="shrink-0" />
          {showBack ? <BackButton /> : null}
          <nav aria-label="Current section" className="flex min-w-0 items-center gap-2 text-sm">
            <Link
              to="/admin/dashboard"
              className="hidden text-muted-foreground hover:text-foreground sm:inline"
            >
              Admin
            </Link>
            <ChevronRight className="hidden size-3 text-muted-foreground sm:block" aria-hidden />
            {parent ? (
              <>
                <Link
                  to={parent.to}
                  className="hidden text-muted-foreground hover:text-foreground sm:inline"
                >
                  {parent.label}
                </Link>
                <ChevronRight
                  className="hidden size-3 text-muted-foreground sm:block"
                  aria-hidden
                />
              </>
            ) : null}
            <span className="truncate font-medium" aria-current="page">
              {pageLabel}
            </span>
          </nav>
          <div className="ml-auto flex min-w-0 shrink-0 items-center gap-2">
            <ThemeToggle iconOnly className="md:hidden" />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  aria-label="Account menu"
                  className="h-10 gap-2 rounded-lg px-1.5 sm:px-2"
                >
                  <span
                    aria-hidden
                    className="grid size-8 shrink-0 place-items-center rounded-full bg-primary/15 text-xs font-semibold text-primary"
                  >
                    {initials}
                  </span>
                  <span className="hidden min-w-0 text-left leading-tight sm:block">
                    <span className="block max-w-36 truncate text-sm font-semibold">
                      {accountName}
                    </span>
                    <span className="block text-xs font-normal text-muted-foreground">
                      {roleLabel}
                    </span>
                  </span>
                  <ChevronDown aria-hidden className="size-4 text-muted-foreground" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={8} className="w-56">
                <DropdownMenuLabel className="min-w-0">
                  <span className="block truncate">{accountName}</span>
                  <span className="block truncate text-xs font-normal text-muted-foreground">
                    {user.email || roleLabel}
                  </span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void signOut()}>
                  <LogOut aria-hidden /> Sign out
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        <StaffAccessContext.Provider value={staffAccess.data}>
          <Outlet />
        </StaffAccessContext.Provider>
        <PhoneBar />
      </SidebarInset>
    </SidebarProvider>
  );
}

const PHONE_LINKS = [
  { to: "/admin/sales" as const, label: "Invoices", icon: ShoppingBag },
  { to: "/admin/customers" as const, label: "Customers", icon: Users },
  { to: "/admin/inventory" as const, label: "Stock", icon: Boxes },
  { to: "/admin/stitching" as const, label: "Tailoring", icon: Scissors },
];

function PhoneBar() {
  return (
    <nav className="fixed inset-x-0 bottom-0 z-40 border-t border-border bg-background/95 pb-[env(safe-area-inset-bottom)] print:hidden md:hidden">
      <div className="grid grid-cols-4">
        {PHONE_LINKS.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            className="flex flex-col items-center gap-1 px-2 py-2 text-xs text-muted-foreground"
            activeProps={{
              className:
                "flex flex-col items-center gap-1 px-2 py-2 text-xs font-medium text-primary",
            }}
          >
            <item.icon className="h-5 w-5" />
            {item.label}
          </Link>
        ))}
      </div>
    </nav>
  );
}

function IdleWarning({ unsaved, onStay }: { unsaved: boolean; onStay: () => void }) {
  return (
    <div
      role="alertdialog"
      aria-labelledby="idle-warning-title"
      className="fixed inset-x-4 bottom-4 z-50 mx-auto max-w-lg rounded-2xl border border-border bg-card p-4 shadow-[var(--shadow-soft)] print:hidden"
    >
      <p id="idle-warning-title" className="text-sm font-medium">
        {idleWarningText(unsaved)}
      </p>
      <Button type="button" className="mt-3 rounded-full" onClick={onStay}>
        Stay logged in
      </Button>
    </div>
  );
}
