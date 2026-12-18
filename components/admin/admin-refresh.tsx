"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function AdminAutoRefresh() {
  const router = useRouter();
  useEffect(() => {
    let timer = 0;
    const refreshIfVisible = () => {
      if (document.visibilityState === "visible") router.refresh();
    };
    const schedule = () => {
      timer = window.setTimeout(() => {
        refreshIfVisible();
        schedule();
      }, 30_000);
    };
    document.addEventListener("visibilitychange", refreshIfVisible);
    window.addEventListener("focus", refreshIfVisible);
    schedule();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", refreshIfVisible);
      window.removeEventListener("focus", refreshIfVisible);
    };
  }, [router]);
  return null;
}

export function AdminDocumentTitle({ title }: { title: string }) {
  useEffect(() => {
    document.title = title;
  }, [title]);
  return null;
}

export function RefreshButton() {
  const router = useRouter();
  return (
    <button
      type="button"
      onClick={() => router.refresh()}
      className="inline-flex min-h-12 items-center justify-center rounded-full border border-line bg-paper-raised px-5 text-base font-semibold text-ink"
    >
      Refresh
    </button>
  );
}
