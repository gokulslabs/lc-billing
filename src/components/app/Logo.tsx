export function Logo({ size = "md" }: { size?: "sm" | "md" | "lg" }) {
  const big = size === "lg";
  const compact = size === "sm";
  return (
    <div className={compact ? "flex min-w-0 items-center gap-2" : "flex items-center gap-3"}>
      <div
        className={`flex items-center justify-center overflow-hidden shrink-0 rounded-full border border-primary/15 bg-white shadow-[var(--shadow-soft)] ${
          big ? "h-14 w-14" : compact ? "h-8 w-8" : "h-10 w-10"
        }`}
      >
        <img
          src="/lc-logo.png?v=20261113-admin"
          alt=""
          className="h-full w-full rounded-full object-contain"
        />
      </div>
      <div className="leading-none">
        <div
          className={`font-display font-semibold text-foreground ${big ? "text-3xl" : compact ? "whitespace-nowrap text-base" : "text-xl"}`}
        >
          Ladies Collections
        </div>
        <div
          className={
            compact
              ? "mt-1 text-[9px] uppercase tracking-[0.19em] text-muted-foreground"
              : "mt-1 text-[10px] uppercase tracking-[0.3em] text-muted-foreground"
          }
        >
          Boutique Manager
        </div>
      </div>
    </div>
  );
}
