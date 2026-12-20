import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/use-auth";

type Desk = {
  mount(node: HTMLElement, token: () => Promise<string>, fullPage?: boolean): () => void;
};

export function OnlineStoreDesk({ fullPage = false }: { fullPage?: boolean }) {
  const { user } = useAuth();
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const id = user?.id;
    if (!id) return;
    let disposed = false;
    let close: (() => void) | undefined;
    const path = "/online-desk/desk.js";
    import(/* @vite-ignore */ path)
      .then((desk: Desk) => {
        if (disposed || !host.current) return;
        close = desk.mount(host.current, async () => {
          const { data } = await supabase.auth.getSession();
          if (!data.session || data.session.user.id !== id)
            throw Error("Sign in to Billing again.");
          return data.session.access_token;
        }, fullPage);
      })
      .catch(() => {
        if (!disposed) setError(true);
      });
    return () => {
      disposed = true;
      close?.();
    };
  }, [user?.id, fullPage]);

  return (
    <div className="min-w-0">
      {error && <p role="alert">Online Store could not load. Reload the page to try again.</p>}
      <div ref={host}>{!error && <p>Opening Online Store…</p>}</div>
    </div>
  );
}
