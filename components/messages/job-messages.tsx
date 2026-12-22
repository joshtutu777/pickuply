import "server-only";

import { MessagePanel, type ChatMessage } from "@/components/messages/message-panel";
import { loadConversationFiles } from "@/lib/messages/load-conversation-files";
import { createClient } from "@/lib/supabase/server";

export async function JobMessages({
  jobId,
  showQuickReplies = false,
}: {
  jobId: string;
  showQuickReplies?: boolean;
}) {
  const supabase = await createClient();
  const { data: threadId } = await supabase.rpc("job_thread", { target_job: jobId });
  if (!threadId) return null;
  const [{ data }, { data: thread }, attachments] = await Promise.all([
    supabase.rpc("thread_messages", { target_thread: threadId }),
    supabase.from("message_threads").select("closes_at").eq("id", threadId).maybeSingle(),
    loadConversationFiles(supabase, threadId),
  ]);
  return (
    <>
    <p className="mt-4 text-base text-muted">Phone numbers and emails are hidden. This chat closes when the job is complete.</p>
    <MessagePanel
      threadId={threadId}
      initial={(data ?? []) as ChatMessage[]}
      closesAt={thread?.closes_at ?? null}
      showQuickReplies={showQuickReplies}
      attachments={attachments}
      reportHref={`/help?job=${jobId}#report`}
    />
    </>
  );
}
