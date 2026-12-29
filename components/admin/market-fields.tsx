import type { ReactNode } from "react";
import { PendingButton } from "@/components/pending-button";

const control = "mt-1 min-h-12 w-full rounded-2xl border border-line bg-paper px-4 text-base font-normal text-ink";

export function Field({
  label,
  name,
  type = "text",
  value,
  required = false,
  hint,
}: {
  label: string;
  name: string;
  type?: string;
  value?: string | null;
  required?: boolean;
  hint?: string;
}) {
  return (
    <label className="block text-base font-semibold text-ink">
      {label}
      {hint ? <span className="block text-sm font-normal text-muted">{hint}</span> : null}
      <input name={name} type={type} defaultValue={value ?? ""} required={required} className={control} />
    </label>
  );
}

export function Check({ label, name, on = false }: { label: string; name: string; on?: boolean }) {
  return (
    <label className="flex min-h-12 items-center gap-3 text-base font-semibold text-ink">
      <input type="checkbox" name={name} defaultChecked={on} className="size-5 shrink-0" />
      {label}
    </label>
  );
}

export function Choice({
  label,
  name,
  options,
  value,
}: {
  label: string;
  name: string;
  options: [string, string][];
  value?: string;
}) {
  return (
    <label className="block text-base font-semibold text-ink">
      {label}
      <select name={name} defaultValue={value ?? options[0][0]} className={control}>
        {options.map(([id, text]) => (
          <option key={id} value={id}>
            {text}
          </option>
        ))}
      </select>
    </label>
  );
}

export const reviewChoices: [string, string][] = [
  ["pending", "Waiting for review"],
  ["approved", "Approved"],
  ["rejected", "Rejected"],
];

export function Save({ label }: { label: string }) {
  return (
    <PendingButton
      idle={label}
      pendingLabel="Saving"
      className="inline-flex min-h-12 w-full items-center justify-center rounded-full bg-brand px-6 text-base font-semibold text-white"
    />
  );
}

export function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="rounded-2xl bg-paper px-4 ring-1 ring-line">
      <summary className="flex min-h-12 cursor-pointer items-center py-2 text-base font-semibold text-brand">{title}</summary>
      <div className="pb-4">{children}</div>
    </details>
  );
}
