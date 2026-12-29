"use client";

import { useEffect, useRef } from "react";
import { selectAndPay } from "@/app/jobs/offer-actions";
import { OfferCard, type OfferSummary } from "@/components/request/offer-card";
import { createClient } from "@/lib/supabase/client";

export type { OfferSummary };

export function OfferChoices({ jobId, offers, timeZone }: { jobId: string; offers: OfferSummary[]; timeZone?: string }) {
  const listRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const seen = new Set<string>();
    const mark = (ids: string[]) => {
      const fresh = ids.filter((id) => id && !seen.has(id));
      for (const id of fresh) seen.add(id);
      if (fresh.length === 0) return;
      void Promise.resolve(createClient().rpc("mark_offers_viewed", { offer_ids: fresh }));
    };
    const onScreen = (node: HTMLElement) => {
      const box = node.getBoundingClientRect();
      return box.height > 0 && box.bottom > 0 && box.top < window.innerHeight;
    };
    const visibleIds = () =>
      [...list.querySelectorAll<HTMLElement>("[data-offer-id]")]
        .filter(onScreen)
        .map((card) => card.dataset.offerId ?? "");
    const check = () => mark(visibleIds());
    check();
    const observer = new IntersectionObserver(
      (entries) => {
        mark(
          entries
            .filter((entry) => entry.isIntersecting)
            .map((entry) => entry.target.getAttribute("data-offer-id") ?? ""),
        );
      },
      { threshold: 0.15 },
    );
    for (const card of list.querySelectorAll<HTMLElement>("[data-offer-id]")) observer.observe(card);
    window.addEventListener("scroll", check, true);
    window.addEventListener("resize", check);
    return () => {
      observer.disconnect();
      window.removeEventListener("scroll", check, true);
      window.removeEventListener("resize", check);
    };
  }, [offers]);

  if (offers.length === 0) return null;
  return (
    <section ref={listRef} className="space-y-3">
      <h2 className="text-lg font-semibold text-ink">Offers</h2>
      <p className="text-base text-muted">Choosing one assigns that driver. Nothing is charged yet.</p>
      {offers.map((offer) => (
        <OfferCard key={offer.offer_id} jobId={jobId} offer={offer} action={selectAndPay} timeZone={timeZone} />
      ))}
    </section>
  );
}
