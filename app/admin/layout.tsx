import Link from "next/link";
import { Suspense } from "react";
import type { Metadata } from "next";
import { AdminNav } from "@/components/admin/admin-nav";
import { AdminAutoRefresh, AdminDocumentTitle } from "@/components/admin/admin-refresh";
import { AdminShellMarker } from "@/components/admin/admin-shell-marker";
import { LoadingMain } from "@/components/loading-main";
import { adminTabTitle } from "@/lib/admin/ops";
import { loadAdminBadgeCounts } from "@/lib/admin/load";
import { loadPhoneProtection } from "@/lib/admin/phone-protection-load";
import { resolveTestLane } from "@/lib/admin/test-lane-server";
import { createClient } from "@/lib/supabase/server";

export async function generateMetadata(): Promise<Metadata> {
  const lane = await resolveTestLane(false);
  const data = await loadAdminBadgeCounts(lane);
  const count = data.error ? 0 : data.needsAction;
  return { title: { absolute: adminTabTitle(count) } };
}

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return (
    <>
      <AdminShellMarker />
      <Suspense fallback={<LoadingMain />}>
        <AdminFrame>{children}</AdminFrame>
      </Suspense>
    </>
  );
}

async function AdminFrame({ children }: { children: React.ReactNode }) {
  const lane = await resolveTestLane(false);
  const data = await loadAdminBadgeCounts(lane);
  const title = adminTabTitle(data.error ? 0 : data.needsAction);
  const supabase = await createClient();
  const { data: threads } = await supabase.rpc("admin_open_threads");
  const messageUnread = ((threads ?? []) as { unread?: number }[]).reduce(
    (sum, thread) => sum + Number(thread.unread ?? 0),
    0,
  );
  const { count: alertUnread } = await supabase
    .from("notifications")
    .select("id", { count: "exact", head: true })
    .is("read_at", null);
  const { count: feedbackNew } = await supabase
    .from("beta_feedback")
    .select("id", { count: "exact", head: true })
    .eq("status", "new");
  const [phoneProtection, { data: adminCount }] = await Promise.all([
    loadPhoneProtection(),
    supabase.rpc("admin_active_admin_count"),
  ]);
  const { data: textRows } = await supabase.from("sms_threads").select("unread_count").gt("unread_count", 0);
  const textUnread = (textRows ?? []).reduce((sum, row) => sum + Number(row.unread_count ?? 0), 0);
  const badges = {
    overview: data.error ? 0 : data.needsAction,
    requests: data.error ? 0 : data.requests,
    drivers: data.error ? 0 : data.drivers,
    messages: messageUnread,
    texts: textUnread,
    alerts: alertUnread ?? 0,
    feedback: feedbackNew ?? 0,
    support: 0,
  };
  const { count: supportOpen } = await supabase
    .from("support_tickets")
    .select("id", { count: "exact", head: true })
    .eq("status", "open")
    .eq("is_test", false);
  badges.support = supportOpen ?? 0;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-1 flex-col md:flex-row">
      <AdminAutoRefresh />
      <AdminDocumentTitle title={title} />
      <AdminNav badges={badges} showTestData={lane !== "test"} />
      <div className="min-w-0 flex-1">
        {phoneProtection.banner ? (
          <p role="alert" className="bg-danger px-4 py-3 text-base font-semibold text-white">
            {phoneProtection.banner}
          </p>
        ) : null}
        {adminCount === 1 ? (
          <p role="status" className="bg-ink px-4 py-3 text-base text-white">
            Only one active admin. Add a second admin before anyone is removed. The recovery steps are in the deployment notes.
          </p>
        ) : null}
        <section className="px-4 pt-4 text-sm text-muted" aria-label="Health">
          Phone protection: {phoneProtection.summary}
          {" · "}
          <Link href="/admin/health" className="font-semibold text-brand">
            Scheduler status
          </Link>
        </section>
        {children}
      </div>
    </div>
  );
}
