import { useEffect, useRef, useState } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Eye, EyeOff, MailCheck } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";
import { signInEmail } from "@/lib/auth-id";
import { retryTemporarySignIn, staffSignInMessage } from "@/lib/staff-sign-in";
import { Logo } from "@/components/app/Logo";
import { ThemeToggle } from "@/components/app/ThemeToggle";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export const Route = createFileRoute("/admin-login")({
  head: () => ({
    meta: [
      { title: "Staff sign in — Ladies Collections" },
      { name: "description", content: "Sign in to the Ladies Collections boutique manager." },
      { property: "og:title", content: "Staff sign in — Ladies Collections" },
      {
        property: "og:description",
        content: "Sign in to the Ladies Collections boutique manager.",
      },
    ],
  }),
  component: AuthPage,
});

type Mode = "signin" | "forgot";

function loadStaffRoles(userId: string) {
  return retryTemporarySignIn(async () => {
    const { data, error, status } = await supabase
      .from("user_roles")
      .select("role")
      .eq("user_id", userId);
    return { data, error: error ? { code: error.code, status } : null };
  });
}

function AuthPage() {
  const navigate = useNavigate();
  const { user, loading } = useAuth();
  const userId = user?.id;
  const [mode, setMode] = useState<Mode>("signin");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [formError, setFormError] = useState("");

  const submitted = useRef(false);

  useEffect(() => {
    if (loading || !userId || submitted.current) return;
    let active = true;
    void loadStaffRoles(userId)
      .then(({ data, error }) => {
        if (!active || submitted.current) return;
        if (error) toast.error("We couldn't verify staff access. Please try again.");
        else if (data?.length) void navigate({ to: "/admin", replace: true });
      })
      .catch(() => {
        if (active && !submitted.current)
          toast.error("We couldn't verify staff access. Please try again.");
      });
    return () => {
      active = false;
    };
  }, [userId, loading, navigate]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setFormError("");
    try {
      if (mode === "signin") {
        submitted.current = true;
        const { data: signedIn, error } = await retryTemporarySignIn(() =>
          supabase.auth.signInWithPassword({ email: signInEmail(email), password }),
        );
        if (error || !signedIn.user) {
          setFormError(staffSignInMessage(error));
        } else {
          const { data: roles, error: roleError } = await loadStaffRoles(signedIn.user.id);
          if (roleError) {
            setFormError("We couldn't verify staff access. Please try again.");
          } else if (!roles?.length) {
            await supabase.auth.signOut({ scope: "local" });
            setFormError(
              "This account doesn't have staff access. Use the customer sign-in instead.",
            );
          } else {
            navigate({ to: "/admin", replace: true });
          }
        }
      } else if (
        !email.includes("@") ||
        signInEmail(email).endsWith("@staff.ladiescollections.local")
      ) {
        setFormError("A mobile login has no inbox. Ask the owner for the password.");
      } else {
        const { error } = await supabase.auth.resetPasswordForEmail(signInEmail(email), {
          redirectTo: `${window.location.origin}/reset-password`,
        });
        if (error) setFormError(error.message);
        else setSent(true);
      }
    } catch (error) {
      setFormError(
        error instanceof TypeError ? staffSignInMessage(error) : staffSignInMessage(null),
      );
    } finally {
      setBusy(false);
    }
  }

  const title = mode === "signin" ? "Sign in" : "Reset password";

  return (
    <main className="relative flex min-h-svh items-center justify-center bg-sidebar px-4 py-10">
      <ThemeToggle iconOnly className="absolute right-4 top-4" />
      <div className="w-full max-w-[25rem] rounded-2xl border border-border bg-card p-6 shadow-sm sm:p-8">
        <div className="mb-5">
          <Logo size="sm" />
        </div>
        {sent ? (
          <div className="text-center">
            <MailCheck className="mx-auto h-10 w-10 text-primary" />
            <h1 className="mt-4 text-3xl font-semibold">Check your email</h1>
            <p className="mt-2 text-sm text-muted-foreground">
              We sent a link to set a new password.
            </p>
            <Button
              variant="ghost"
              className="mt-6"
              onClick={() => {
                setSent(false);
                setMode("signin");
              }}
            >
              Back to sign in
            </Button>
          </div>
        ) : (
          <>
            <h1 className="font-sans text-2xl font-semibold">{title}</h1>
            {mode === "forgot" ? (
              <p className="mt-1 text-sm text-muted-foreground">
                Enter the email on the account. A mobile number has no inbox.
              </p>
            ) : null}
            <form onSubmit={onSubmit} className="mt-6 space-y-4">
              <div className="space-y-2">
                <Label htmlFor="email">Email or phone number</Label>
                <Input
                  id="email"
                  type="text"
                  autoComplete="username"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
              {mode !== "forgot" && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="password">Password</Label>
                    {mode === "signin" && (
                      <button
                        type="button"
                        onClick={() => {
                          setFormError("");
                          setMode("forgot");
                        }}
                        className="text-xs text-primary hover:underline"
                      >
                        Forgot password?
                      </button>
                    )}
                  </div>
                  <div className="relative">
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      autoComplete="current-password"
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="pr-11"
                    />
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="absolute inset-y-0 right-0"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                      onClick={() => setShowPassword(!showPassword)}
                    >
                      {showPassword ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
                    </Button>
                  </div>
                </div>
              )}
              {formError ? (
                <p role="alert" className="text-sm text-destructive">
                  {formError}
                </p>
              ) : null}
              <Button type="submit" className="ml-auto flex" disabled={busy}>
                {busy ? "Please wait…" : mode === "signin" ? "Sign in" : "Send reset link"}
              </Button>
            </form>
            {mode === "forgot" ? (
              <div className="mt-6 text-center text-sm text-muted-foreground">
                <button
                  onClick={() => {
                    setFormError("");
                    setMode("signin");
                  }}
                  className="text-primary hover:underline"
                >
                  Back to sign in
                </button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </main>
  );
}
