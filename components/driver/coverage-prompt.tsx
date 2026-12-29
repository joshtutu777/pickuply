"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { loadMyAreas } from "@/lib/driver/coverage-client";
import { coverageAnchor, coverageHref, coveragePromptCopy, coveragePrompts, type CoveragePrompt } from "@/lib/driver/coverage-prompt";

/** One card per area that still needs coverage. */
export function CoveragePromptList({ prompts, onSamePage = false }: { prompts: CoveragePrompt[]; onSamePage?: boolean }) {
  if (prompts.length === 0) return null;
  const linkClass = "mt-3 inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-5 text-base font-semibold text-white";
  return (
    <div className="space-y-3" data-coverage-prompts="">
      {prompts.map((prompt) => {
        const copy = coveragePromptCopy(prompt);
        return (
          <section key={prompt.id} aria-label={copy.title} className="rounded-3xl bg-brand-soft p-4 ring-1 ring-brand">
            <h2 className="text-lg font-semibold text-ink">{copy.title}</h2>
            <p className="mt-2 text-base text-ink">{copy.body}</p>
            {onSamePage ? (
              <a href={`#${coverageAnchor(prompt.id)}`} className={linkClass}>
                {copy.link}
              </a>
            ) : (
              <Link href={coverageHref(prompt.id)} className={linkClass}>
                {copy.link}
              </Link>
            )}
          </section>
        );
      })}
    </div>
  );
}

/**
 * The dashboard version. It checks again whenever the dashboard is shown,
 * because Next can keep this page from before the driver saved their choices.
 */
export function DashboardCoveragePrompts({ initial, refreshKey = 0 }: { initial: CoveragePrompt[]; refreshKey?: number }) {
  const [done, setDone] = useState<string[]>([]);

  useEffect(() => {
    if (initial.length === 0) return;
    let cancelled = false;
    void loadMyAreas().then((areas) => {
      if (cancelled || !areas) return;
      const open = new Set(coveragePrompts(areas).map((prompt) => prompt.id));
      setDone(initial.filter((prompt) => !open.has(prompt.id)).map((prompt) => prompt.id));
    });
    return () => {
      cancelled = true;
    };
  }, [initial, refreshKey]);

  const shown = initial.filter((prompt) => !done.includes(prompt.id));
  if (shown.length === 0) return null;
  return (
    <div className="mt-6">
      <CoveragePromptList prompts={shown} />
    </div>
  );
}
