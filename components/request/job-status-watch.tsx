"use client";

import { useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { pollInterval, realtimeEqualityFilter } from "@/lib/ui/poll-backoff";
import { startVisiblePoll } from "@/lib/ui/visible-poll";

/** Reload this job when its status changes, including a driver delivery update. */
export function JobStatusWatch({ jobId, status, driver = false }: { jobId: string; status: string; driver?: boolean }) {
  const router = useRouter();
  const seen = useRef(status);

  useEffect(() => {
    seen.current = status;
  }, [status]);

  useEffect(() => {
    const supabase = createClient();
    let timer = 0;
    const refresh = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => router.refresh(), 300);
    };
    const check = async () => {
      const { data, error } = driver
        ? await supabase.rpc("driver_jobs", { target_job: jobId }).select("status").maybeSingle<{ status: string }>()
        : await supabase.from("jobs").select("status").eq("id", jobId).maybeSingle();
      if (error) return false;
      if (data?.status && data.status !== seen.current) {
        seen.current = data.status;
        refresh();
      }
      return true;
    };
    let realtimeReady = false;
    const statusFilter = realtimeEqualityFilter("id", jobId);
    const channel = statusFilter
      ? supabase
          .channel(`job-status-${jobId}`)
          .on(
            "postgres_changes",
            { event: "UPDATE", schema: "public", table: "jobs", filter: statusFilter },
            refresh,
          )
          .subscribe((status) => {
            realtimeReady = status === "SUBSCRIBED";
          })
      : null;
    const stopPoll = startVisiblePoll(() => pollInterval(realtimeReady, 30_000, 4_000), check, 4_000);
    return () => {
      window.clearTimeout(timer);
      stopPoll();
      if (channel) void supabase.removeChannel(channel);
    };
  }, [jobId, router, driver]);

  return null;
}
