import assert from "node:assert/strict";
import test from "node:test";
import { filesForMessage, looseConversationFiles, type ConversationFile } from "./conversation-files";

const files: ConversationFile[] = [
  { id: "a", messageId: "one", name: "a.jpg", kind: "image", typeLabel: "JPEG image", url: "https://example.test/a" },
  { id: "b", messageId: "two", name: "b.pdf", kind: "file", typeLabel: "PDF", url: null },
  { id: "c", messageId: "one", name: "c.png", kind: "image", typeLabel: "PNG image", url: "https://example.test/c" },
  { id: "d", messageId: null, name: "loose.jpg", kind: "image", typeLabel: "JPEG image", url: "https://example.test/d" },
];

test("conversation photos stay with the message that sent them", () => {
  assert.deepEqual(
    filesForMessage(files, "one").map((file) => file.id),
    ["a", "c"],
  );
  assert.deepEqual(filesForMessage(files, "missing"), []);
});

test("a file without a message stays in the other-files list", () => {
  assert.deepEqual(
    looseConversationFiles(files).map((file) => file.id),
    ["d"],
  );
});
