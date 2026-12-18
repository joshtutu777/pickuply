import assert from "node:assert/strict";
import test from "node:test";
import { messageUnreadCount } from "./unread-count";

test("the header uses the count and falls back to the inbox list", async () => {
  const counted = await messageUnreadCount({
    rpc: async (fn) => (fn === "my_message_unread_count" ? { data: 3, error: null } : { data: [], error: null }),
  });
  assert.equal(counted, 3);

  const fallback = await messageUnreadCount({
    rpc: async (fn) =>
      fn === "my_message_unread_count"
        ? { data: null, error: { message: "missing" } }
        : { data: [{ unread: 2 }, { unread: 1 }], error: null },
  });
  assert.equal(fallback, 3);
});
