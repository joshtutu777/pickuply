import "server-only";

import { describeAttachment, safeMessageFilePath } from "@/lib/admin/message-files";
import type { ConversationFile } from "@/lib/messages/conversation-files";
import { createClient } from "@/lib/supabase/server";

/** Short-lived links. The conversation poll asks for a new one before this expires. */
export const CONVERSATION_FILE_URL_SECONDS = 300;

type ServerClient = Awaited<ReturnType<typeof createClient>>;

/**
 * Load conversation files as the signed-in person.
 * Storage stays private. A missing or expired link is returned as url: null
 * so the page can show a retry instead of hiding the file.
 */
export async function loadConversationFiles(
  supabase: ServerClient,
  threadId: string,
): Promise<ConversationFile[]> {
  const { data, error } = await supabase
    .from("message_attachments")
    .select("id, message_id, storage_path")
    .eq("thread_id", threadId);
  if (error || !data) return [];

  const files: ConversationFile[] = [];
  for (const row of data) {
    if (!safeMessageFilePath(row.storage_path)) continue;
    const described = describeAttachment(row.storage_path);
    const signed = await supabase.storage
      .from("message-files")
      .createSignedUrl(row.storage_path, CONVERSATION_FILE_URL_SECONDS);
    files.push({
      id: row.id,
      messageId: row.message_id,
      name: described.name,
      kind: described.kind,
      typeLabel: described.typeLabel,
      url: signed.data?.signedUrl ?? null,
    });
  }
  return files;
}
