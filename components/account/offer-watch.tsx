"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { pollInterval } from "@/lib/ui/poll-backoff";
import { startVisiblePoll } from "@/lib/ui/visible-poll";

/** Refetch customer offer counts when an offer changes. A late refresh cannot replace a newer one. */
export function CustomerOfferWatch() {
  const router = useRouter();
  const generation = useRef(0);

  useEffect(() => {
    let timer = 0;
    const refresh = () => {
      const token = ++generation.current;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (token !== generation.current) return;
        router.refresh();
      }, 400);
    };
    let realtimeReady = false;
    const supabase = createClient();
    // job_offers has no customer column. Row security still limits each event to
    // this customer's jobs, the offering driver, or an admin. The poll is the backup.
    const channel = supabase
      .channel("customer-offer-counts")
      .on("postgres_changes", { event: "*", schema: "public", table: "job_offers" }, refresh)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "offer_views" }, refresh)
      .subscribe((status) => {
        realtimeReady = status === "SUBSCRIBED";
      });
    const stopPoll = startVisiblePoll(() => pollInterval(realtimeReady, 30_000, 20_000), async () => {
      refresh();
      return true;
    }, 20_000);
    return () => {
      window.clearTimeout(timer);
      stopPoll();
      void supabase.removeChannel(channel);
    };
  }, [router]);

  return null;
}
