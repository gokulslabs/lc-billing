import { createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { ArrowUpRight, MessageSquare, Pencil, Plus, Search, Trash2 } from "lucide-react";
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
import { Textarea } from "@/components/ui/textarea";
import { useIsAdmin } from "@/hooks/use-is-admin";
import { apiFetch } from "@/lib/api";
import { toast } from "sonner";

export const Route = createFileRoute("/_authenticated/admin/whatsapp")({
  head: () => ({ meta: [{ title: "WhatsApp campaigns — Ladies Collections" }] }),
  component: CampaignsPage,
});

type Campaign = { id: string; title: string; message: string; updated_at: string };
type Draft = Pick<Campaign, "title" | "message"> & { id?: string };
const endpoint = "/api/counter/campaigns";
const updatedDate = new Intl.DateTimeFormat("en-IN", {
  dateStyle: "medium",
  timeZone: "Asia/Kolkata",
});

function CampaignsPage() {
  const admin = useIsAdmin();
  const client = useQueryClient();
  const [search, setSearch] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [removing, setRemoving] = useState<Campaign | null>(null);
  const queryKey = ["whatsapp-campaigns"];
  const campaigns = useQuery({
    queryKey,
    enabled: admin,
    queryFn: () => apiFetch<{ campaigns: Campaign[] }>(endpoint),
  });
  const save = useMutation({
    mutationFn: ({ id, title, message }: Draft) =>
      apiFetch(id ? `${endpoint}/${id}` : endpoint, {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify({ title, message }),
      }),
    onSuccess: () => {
      setDraft(null);
      toast.success("Campaign draft saved.");
      return client.invalidateQueries({ queryKey });
    },
  });
  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`${endpoint}/${id}`, { method: "DELETE" }),
    onSuccess: () => {
      setRemoving(null);
      return client.invalidateQueries({ queryKey });
    },
    onError: (error) => toast.error(error.message),
  });
  function openDraft(next: Draft) {
    save.reset();
    setDraft(next);
  }

  const phrase = search.trim().toLowerCase();
  const items = (campaigns.data?.campaigns ?? []).filter((c) =>
    `${c.title} ${c.message}`.toLowerCase().includes(phrase),
  );
  return (
    <div className="mx-auto w-full min-w-0 max-w-[100rem] space-y-5 p-4 md:p-8">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-semibold">WhatsApp campaigns</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Save promotions and open them in WhatsApp for sending.
          </p>
        </div>
        {admin ? (
          <Button onClick={() => openDraft({ title: "", message: "" })}>
            <Plus aria-hidden />
            New campaign
          </Button>
        ) : null}
      </header>
      {!admin ? (
        <p role="status">Campaigns are available to admins.</p>
      ) : (
        <section className="overflow-hidden rounded-xl border bg-card">
          <div className="border-b p-4">
            <h2 className="flex items-center gap-2 font-semibold">
              <MessageSquare className="size-4" aria-hidden /> Saved campaigns
            </h2>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
              <div className="relative w-full sm:max-w-xs">
                <Search
                  className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground"
                  aria-hidden
                />
                <Input
                  aria-label="Search campaigns"
                  placeholder="Search campaigns"
                  className="pl-9"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              {campaigns.data ? (
                <p className="text-sm text-muted-foreground" aria-live="polite">
                  {items.length} {items.length === 1 ? "campaign" : "campaigns"}
                  {phrase ? ` of ${campaigns.data.campaigns.length}` : ""}
                </p>
              ) : null}
            </div>
          </div>
          {campaigns.isLoading ? (
            <p className="p-4 text-sm" role="status">
              Loading campaigns…
            </p>
          ) : null}
          {campaigns.error ? (
            <p className="p-4 text-sm text-destructive" role="alert">
              {campaigns.error.message}
            </p>
          ) : null}
          {campaigns.data && items.length === 0 ? (
            <p className="p-6 text-center text-sm text-muted-foreground">
              {phrase ? "No campaigns match your search." : "No campaign drafts yet."}
            </p>
          ) : null}
          <ul>
            {items.map((item) => (
              <li
                key={item.id}
                className="flex flex-wrap items-start justify-between gap-3 border-b p-4 last:border-b-0"
              >
                <div className="min-w-0">
                  <h3 className="break-words text-sm font-semibold">{item.title}</h3>
                  <p className="mt-1 max-w-prose whitespace-pre-wrap break-words text-sm text-muted-foreground">
                    {item.message}
                  </p>
                  <p className="mt-2 text-xs text-muted-foreground">
                    Updated{" "}
                    <time dateTime={item.updated_at}>
                      {updatedDate.format(new Date(item.updated_at))}
                    </time>
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <Button asChild variant="outline" size="sm">
                    <a
                      href={`https://wa.me/?text=${encodeURIComponent(item.message)}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      Open in WhatsApp <ArrowUpRight aria-hidden />
                    </a>
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Edit ${item.title}`}
                    title="Edit campaign"
                    onClick={() => openDraft(item)}
                  >
                    <Pencil aria-hidden />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={`Delete ${item.title}`}
                    title="Delete campaign"
                    onClick={() => setRemoving(item)}
                  >
                    <Trash2 aria-hidden />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Dialog
        open={draft !== null}
        onOpenChange={(open) => {
          if (!open && !save.isPending) setDraft(null);
        }}
      >
        <DialogContent>
          {draft && (
            <form
              className="space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                if (!save.isPending && draft.title.trim() && draft.message.trim())
                  save.mutate(draft);
              }}
            >
              <DialogHeader>
                <DialogTitle>{draft.id ? "Edit campaign" : "New campaign"}</DialogTitle>
                <DialogDescription>
                  Choose recipients and send from WhatsApp once the draft is saved.
                </DialogDescription>
              </DialogHeader>
              <label className="block text-sm">
                Campaign title
                <Input
                  className="mt-1"
                  value={draft.title}
                  maxLength={120}
                  required
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
              </label>
              <label className="block text-sm">
                Message
                <Textarea
                  className="mt-1"
                  value={draft.message}
                  maxLength={2000}
                  required
                  onChange={(e) => setDraft({ ...draft, message: e.target.value })}
                  rows={6}
                />
                <span className="mt-1 block text-right text-xs text-muted-foreground">
                  {draft.message.length} / 2,000
                </span>
              </label>
              {save.error ? (
                <p role="alert" className="text-sm text-destructive">
                  {save.error.message}
                </p>
              ) : null}
              <DialogFooter>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => setDraft(null)}
                  disabled={save.isPending}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  disabled={save.isPending || !draft.title.trim() || !draft.message.trim()}
                >
                  {save.isPending ? "Saving…" : "Save draft"}
                </Button>
              </DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open && !remove.isPending) setRemoving(null);
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete campaign draft?</DialogTitle>
            <DialogDescription>{removing?.title}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRemoving(null)} disabled={remove.isPending}>
              Keep draft
            </Button>
            <Button
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => {
                if (removing) remove.mutate(removing.id);
              }}
            >
              Delete draft
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
