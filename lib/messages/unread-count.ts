type UnreadRpc = {
  rpc: (fn: "my_message_unread_count" | "my_inbox") => PromiseLike<{ data: unknown; error: unknown }>;
};

/** Prefer the count function. The inbox list remains the fallback until that function is deployed. */
export async function messageUnreadCount(supabase: UnreadRpc): Promise<number> {
  const counted = await supabase.rpc("my_message_unread_count");
  if (!counted.error && typeof counted.data === "number") return counted.data;
  const inbox = await supabase.rpc("my_inbox");
  if (inbox.error || !Array.isArray(inbox.data)) return 0;
  return inbox.data.reduce<number>((sum, row) => {
    const unread = row && typeof row === "object" && "unread" in row ? Number(row.unread ?? 0) : 0;
    return sum + (Number.isFinite(unread) ? unread : 0);
  }, 0);
}
