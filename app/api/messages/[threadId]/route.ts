import { connection } from "next/server";
import { NextResponse } from "next/server";
import { loadConversationFiles } from "@/lib/messages/load-conversation-files";
import { queueMessageAlert } from "@/lib/notifications/message-send";
import { saveThenNotify } from "@/lib/notifications/message-sms";
import { createClient } from "@/lib/supabase/server";

type ChatMessage = {
  id: string;
  body: string;
  created_at: string;
  mine: boolean;
  sender_name: string;
};

async function loadConversation(threadId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  await supabase.rpc("mark_thread_read", { target_thread: threadId });
  const { data, error } = await supabase.rpc("thread_messages", { target_thread: threadId });
  if (error) return null;
  const attachments = await loadConversationFiles(supabase, threadId);
  return { messages: (data ?? []) as ChatMessage[], attachments };
}

export async function GET(
  _request: Request,
  context: { params: Promise<{ threadId: string }> },
) {
  await connection();
  const { threadId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(threadId)) {
    return NextResponse.json({ messages: [], attachments: [] }, { status: 400 });
  }
  const conversation = await loadConversation(threadId);
  if (!conversation) return NextResponse.json({ messages: [], attachments: [] }, { status: 401 });
  return NextResponse.json(conversation);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ threadId: string }> },
) {
  await connection();
  const { threadId } = await context.params;
  if (!/^[0-9a-f-]{36}$/i.test(threadId)) {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  let body = "";
  try {
    const payload = (await request.json()) as { body?: unknown };
    body = typeof payload.body === "string" ? payload.body : "";
  } catch {
    return NextResponse.json({ ok: false }, { status: 400 });
  }
  const supabase = await createClient();
  const saved = await saveThenNotify(
    async () => {
      const { data, error } = await supabase.rpc("post_message", {
        target_thread: threadId,
        message_body: body,
      });
      if (error || typeof data !== "string") throw new Error("message was not saved");
      return data;
    },
    (messageId) => queueMessageAlert(threadId, messageId),
  ).catch(() => null);
  if (!saved) return NextResponse.json({ ok: false }, { status: 400 });
  const conversation = await loadConversation(threadId);
  return NextResponse.json(conversation ?? { messages: [], attachments: [] });
}
