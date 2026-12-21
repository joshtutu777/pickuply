import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { resolveSupportThread } from "@/app/admin/messages/actions";
import { BackLink } from "@/components/back-link";
import { AdminConversation, type AdminChatFile, type AdminChatMessage } from "@/components/admin/admin-conversation";
import { PersonLink } from "@/components/admin/person-link";
import { loadAdminPeople } from "@/lib/admin/account-search-load";
import { describeAttachment, safeMessageFilePath } from "@/lib/admin/message-files";
import { LoadingMain } from "@/components/loading-main";
import { requireAdmin } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: { absolute: "Message · Pickuply Admin" } };

export default function AdminMessagePage({ params }: PageProps<"/admin/messages/[id]">) {
  return (
    <Suspense fallback={<LoadingMain />}>
      <AdminMessage params={params} />
    </Suspense>
  );
}

async function AdminMessage({ params }: { params: PageProps<"/admin/messages/[id]">["params"] }) {
  await requireAdmin("/admin");
  const { id } = await params;
  const supabase = await createClient();
  const { data: thread } = await supabase
    .from("message_threads")
    .select("id, kind, closes_at, resolved_at, requester_id, driver_id, job_id")
    .eq("id", id)
    .maybeSingle();
  if (!thread) notFound();
  const people = await loadAdminPeople([thread.requester_id, thread.driver_id].filter((id): id is string => Boolean(id)));
  const history = await supabase.rpc("admin_conversation_history", {
    include_test: true,
    list_filter: "all",
    search_text: thread.job_id ?? id,
    on_date: "",
  });
  const meta = ((history.data ?? []) as {
    job_status: string | null;
    payment_status: string | null;
    cancel_by: string | null;
    cancel_reason: string | null;
    earlier_drivers: string | null;
    group_name: string;
    thread_id: string;
  }[]).find((row) => row.thread_id === id);
  const [{ data }, { data: attachmentRows, error: attachmentError }] = await Promise.all([
    supabase.rpc("thread_messages", { target_thread: id }),
    supabase.from("message_attachments").select("id, message_id, storage_path").eq("thread_id", id),
  ]);
  const messages = (data ?? []) as AdminChatMessage[];
  const visibleIds = new Set(messages.map((message) => message.id));
  const files: AdminChatFile[] = [];
  if (!attachmentError) {
    for (const row of attachmentRows ?? []) {
      if (row.message_id != null && !visibleIds.has(row.message_id)) continue;
      if (!safeMessageFilePath(row.storage_path)) continue;
      const described = describeAttachment(row.storage_path);
      const signed = await supabase.storage.from("message-files").createSignedUrl(row.storage_path, 60 * 60);
      files.push({
        id: row.id,
        messageId: row.message_id,
        name: described.name,
        kind: described.kind,
        typeLabel: described.typeLabel,
        url: signed.data?.signedUrl ?? null,
      });
    }
  }
  return (
    <main className="mx-auto w-full max-w-xl flex-1 px-4 py-8">
      <BackLink href="/admin/messages" label="Messages" />
      <h1 className="font-display text-4xl font-semibold text-ink">Message</h1>
      <p className="mt-3">
        <Link href="/admin/messages/deleted" className="inline-flex min-h-12 items-center font-semibold text-brand">
          Deleted messages
        </Link>
      </p>
      <p className="mt-3 flex flex-wrap gap-4">
        {thread.requester_id ? (
          <PersonLink id={thread.requester_id} role={people.get(thread.requester_id)?.role ?? "customer"} name={people.get(thread.requester_id)?.name} fallback="Customer" />
        ) : null}
        {thread.driver_id ? (
          <PersonLink id={thread.driver_id} role="driver" name={people.get(thread.driver_id)?.name} fallback="Driver" />
        ) : null}
      </p>
      {meta ? (
        <div className="mt-4 grid gap-1 text-base text-ink">
          <p>Status: {meta.group_name}{meta.job_status ? ` · booking ${meta.job_status}` : ""}{meta.payment_status ? ` · payment ${meta.payment_status}` : ""}</p>
          {meta.group_name === "cancelled" ? (
            <p>
              Cancelled by {meta.cancel_by ?? "Pickuply"}
              {meta.cancel_reason ? `. Reason: ${meta.cancel_reason}` : ""}
            </p>
          ) : null}
          {meta.earlier_drivers ? <p>Earlier driver: {meta.earlier_drivers}</p> : null}
        </div>
      ) : null}
      {thread.kind === "support" && !thread.resolved_at ? (
        <form action={resolveSupportThread} className="mt-4">
          <input type="hidden" name="threadId" value={id} />
          <button type="submit" className="inline-flex min-h-12 items-center justify-center rounded-full bg-ink px-6 font-semibold text-white">
            Mark resolved
          </button>
        </form>
      ) : null}
      {thread.resolved_at ? <p className="mt-4 text-base text-ink">This conversation is resolved and read-only.</p> : null}
      <AdminConversation
        threadId={id}
        initialMessages={messages}
        initialFiles={files}
        closesAt={thread.resolved_at ?? thread.closes_at}
        filesUnavailable={Boolean(attachmentError)}
      />
    </main>
  );
}
