"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";

export function AccountSearch({
  label = "Search",
  placeholder = "Name, email, or phone",
}: {
  label?: string;
  placeholder?: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const query = searchParams.toString();
  const current = searchParams.get("q") ?? "";
  const [value, setValue] = useState(current);
  const [pending, setPending] = useState(false);

  useEffect(() => {
    setValue(current);
  }, [current]);

  useEffect(() => {
    if (value === current) return;
    const handle = window.setTimeout(() => {
      const next = new URLSearchParams(query);
      const trimmed = value.trim().replace(/\s+/g, " ");
      if (trimmed) next.set("q", trimmed);
      else next.delete("q");
      next.delete("page");
      const nextQuery = next.toString();
      if (nextQuery === query) {
        setPending(false);
        return;
      }
      setPending(true);
      router.replace(nextQuery ? `${pathname}?${nextQuery}` : pathname);
    }, 300);
    return () => window.clearTimeout(handle);
  }, [value, current, pathname, router, query]);

  useEffect(() => {
    setPending(false);
  }, [query]);

  return (
    <label className="block font-semibold text-ink">
      {label}
      <input
        value={value}
        onChange={(event) => setValue(event.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        className="mt-2 min-h-12 w-full rounded-2xl border border-line bg-paper px-4"
      />
      {pending ? <span className="mt-2 block text-sm font-normal text-muted">Searching…</span> : null}
    </label>
  );
}
