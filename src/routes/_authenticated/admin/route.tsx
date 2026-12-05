import { useRef, type CSSProperties } from "react";
import {
  createFileRoute,
  Link,
  Outlet,
  redirect,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import { BackButton } from "@/components/app/BackButton";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Boxes, ChevronRight, LogOut, Scissors, ShoppingBag, Users } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { useIdleLogout } from "@/hooks/use-idle-logout";
import { clearActivity, idleWarningText } from "@/lib/idle";
import { MODULE_GROUPS, MODULES, NESTED_MODULES } from "@/lib/modules";
import { ExportExcelButton } from "@/components/app/ExportExcelButton";
import { Logo } from "@/components/app/Logo";
import { ThemeToggle } from "@/components/app/ThemeToggle";
import { loadMasterExport } from "@/lib/master-export";
import { Button } from "@/components/ui/button";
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
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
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

  if (isLoading || !user) {
    return (
      <div className="flex min-h-screen items-center justify-center text-muted-foreground">
        Loading…
      </div>
    );
  }

  const idleWarning = idle.warning ? (
    <IdleWarning unsaved={idle.unsaved} onStay={idle.stay} />
  ) : null;

  if (!roles || roles.length === 0) {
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
      style={{ "--sidebar-width-icon": "4.25rem" } as CSSProperties}
    >
      {idleWarning}
      <Sidebar collapsible="icon" className="print:hidden">
        <SidebarHeader className="flex-row items-center border-b border-sidebar-border px-4 py-4 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-2">
          <div className="min-w-0 group-data-[collapsible=icon]:[&_.leading-none]:hidden group-data-[collapsible=icon]:[&_.rounded-full]:h-8 group-data-[collapsible=icon]:[&_.rounded-full]:w-8">
            <Logo />
          </div>
        </SidebarHeader>
        <SidebarContent className="gap-1">
          {MODULE_GROUPS.map(({ title, keys }) => (
            <SidebarGroup key={title} className="px-3 py-1.5">
              <SidebarGroupLabel className="h-7 px-2 text-[0.7rem] font-semibold uppercase tracking-wider">
                {title}
              </SidebarGroupLabel>
              <SidebarGroupContent>
                <SidebarMenu>
                  {keys.map((key) => {
                    const item = MODULES.find((module) => module.key === key);
                    if (
                      !item?.to ||
                      (!isAdmin && ["employees", "attendance", "whatsapp"].includes(key))
                    )
                      return null;
                    return (
                      <SidebarMenuItem key={key}>
                        <SidebarMenuButton
                          asChild
                          tooltip={item.label}
                          isActive={parent?.to === item.to || currentModule?.to === item.to}
                          className="h-10 rounded-lg"
                        >
                          <Link
                            to={item.to}
                            activeProps={{
                              className:
                                "bg-sidebar-accent font-semibold text-sidebar-accent-foreground",
                            }}
                          >
                            <item.icon />
                            <span>{item.label}</span>
                          </Link>
                        </SidebarMenuButton>
                        {key === "reports" && pathname.startsWith("/admin/reports") ? (
                          <SidebarMenuSub className="group-data-[collapsible=icon]:hidden">
                            <SidebarMenuSubItem>
                              <SidebarMenuSubButton
                                asChild
                                isActive={pathname.startsWith("/admin/reports/advanced-analytics")}
                              >
                                <Link to="/admin/reports/advanced-analytics">
                                  Advanced Analytics
                                </Link>
                              </SidebarMenuSubButton>
                            </SidebarMenuSubItem>
                          </SidebarMenuSub>
                        ) : null}
                      </SidebarMenuItem>
                    );
                  })}
                </SidebarMenu>
              </SidebarGroupContent>
            </SidebarGroup>
          ))}
        </SidebarContent>
        <SidebarFooter className="border-t border-sidebar-border p-4 group-data-[collapsible=icon]:items-center group-data-[collapsible=icon]:p-2">
          {isAdmin ? (
            <ExportExcelButton
              filename="ladies-collections"
              label="Export all data"
              className="mb-2 w-full group-data-[collapsible=icon]:hidden"
              load={loadMasterExport}
            />
          ) : null}
          <ThemeToggle className="mb-2" />
        </SidebarFooter>
        <SidebarRail />
      </Sidebar>
      <SidebarInset className="counter-surface min-w-0 pb-[calc(4.25rem+env(safe-area-inset-bottom))] md:pb-0">
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-card/95 px-4 print:hidden md:px-7">
          <SidebarTrigger className="shrink-0" />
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
          <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3">
            <div className="min-w-0 text-right">
              <div
                className="max-w-32 truncate text-sm font-medium"
                title={profile?.full_name?.trim() || user.email || undefined}
              >
                {profile?.full_name?.trim() || "Staff"}
              </div>
              <div className="text-xs text-muted-foreground">{isAdmin ? "Admin" : "Staff"}</div>
            </div>
            <Button
              variant="outline"
              size="sm"
              className="shrink-0 rounded-full px-2.5 sm:px-3"
              title="Sign out"
              aria-label="Sign out"
              onClick={signOut}
            >
              <LogOut className="h-4 w-4 sm:mr-2" />
              <span className="hidden sm:inline">Sign out</span>
            </Button>
            <ThemeToggle iconOnly className="md:hidden" />
          </div>
        </header>
        {pathname.replace(/\/$/, "") !== "/admin/dashboard" &&
        pathname.replace(/\/$/, "") !== "/admin/sales" ? (
          <div className="mx-auto flex w-full max-w-[100rem] justify-end px-4 pt-4 print:hidden md:px-10">
            <BackButton />
          </div>
        ) : null}
        <Outlet />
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
