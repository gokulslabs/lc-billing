import { useState, type ReactNode } from "react";
import { useMutation } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api";
import type { Customer } from "@/lib/customers";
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

export function CustomerDialog({
  open,
  customer,
  onOpenChange,
  onSaved,
}: {
  open: boolean;
  customer: Customer | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState(customer?.name ?? "");
  const [phone, setPhone] = useState(customer?.phone ?? "");
  const [bookNo, setBookNo] = useState(customer?.bookNo ?? "");
  const [address, setAddress] = useState(customer?.address ?? "");
  const [seen, setSeen] = useState<string | null>(null);
  const mode = open ? (customer?.id ?? "new") : null;
  if (mode && seen !== mode) {
    setSeen(mode);
    setName(customer?.name ?? "");
    setPhone(customer?.phone ?? "");
    setBookNo(customer?.bookNo ?? "");
    setAddress(customer?.address ?? "");
  }

  const save = useMutation({
    mutationFn: (confirmDuplicate: boolean) => {
      const body = JSON.stringify({ name, phone, bookNo, address, confirmDuplicate });
      if (customer) return apiFetch(`/api/customers/${customer.id}`, { method: "PATCH", body });
      return apiFetch("/api/customers", { method: "POST", body });
    },
    onSuccess: () => {
      toast.success(customer ? "Customer updated." : "Customer added.");
      onSaved();
    },
    onError: (error: Error, confirmDuplicate) => {
      if (!confirmDuplicate && error.message.includes("already on another customer")) {
        if (window.confirm(`${error.message}`)) save.mutate(true);
        return;
      }
      toast.error(error.message);
    },
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{customer ? "Edit customer" : "Add customer"}</DialogTitle>
          <DialogDescription>
            The book number is the one used on the shop counter.
          </DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate(false);
          }}
        >
          <Field label="Name" id="customer-name">
            <Input
              id="customer-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              required
              maxLength={120}
            />
          </Field>
          <Field label="Phone" id="customer-phone">
            <Input
              id="customer-phone"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              maxLength={20}
            />
          </Field>
          <Field label="Book no." id="customer-book">
            <Input
              id="customer-book"
              value={bookNo}
              onChange={(event) => setBookNo(event.target.value)}
              maxLength={40}
            />
          </Field>
          <Field label="Address" id="customer-address">
            <Input
              id="customer-address"
              value={address}
              onChange={(event) => setAddress(event.target.value)}
              maxLength={300}
            />
          </Field>
          <DialogFooter>
            <Button type="submit" className="rounded-full" disabled={save.isPending}>
              {save.isPending ? "Saving…" : customer ? "Save" : "Add customer"}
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
