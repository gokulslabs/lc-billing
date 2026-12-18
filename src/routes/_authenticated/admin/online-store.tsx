import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";

export const Route = createFileRoute("/_authenticated/admin/online-store")({
  head: () => ({ meta: [{ title: "Online Store — Ladies Collections" }] }),
  component: OnlineStore,
});

type Desk = {
  mount(node: HTMLElement, token: () => Promise<string>): () => void;
};

function OnlineStore() {
  const { user } = useAuth();
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const id = user?.id;
    if (!id) return;
    let disposed = false;
    let close: (() => void) | undefined;
    // The desk has its own React bundle and styles. Only load them on this route.
    const path = "/online-desk/desk.js";
    import(/* @vite-ignore */ path)
      .then((desk: Desk) => {
        if (disposed || !host.current) return;
        close = desk.mount(host.current, async () => {
          const { data } = await supabase.auth.getSession();
          if (!data.session || data.session.user.id !== id)
            throw Error("Sign in to Billing again.");
          return data.session.access_token;
        });
      })
      .catch(() => {
        if (!disposed) setError(true);
      });
    return () => {
      disposed = true;
      close?.();
    };
  }, [user?.id]);

  return (
    <div className="min-w-0 p-4 md:p-8">
      {error && <p role="alert">Online Store could not load. Check the local build and reload.</p>}
      <div ref={host}>{!error && <p>Opening Online Store…</p>}</div>
    </div>
  );
}
