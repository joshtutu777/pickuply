import assert from "node:assert/strict";
import test from "node:test";
import {
  attachmentsForMessage,
  canDeleteParticipantMessage,
  deleteMessageError,
  describeAttachment,
  safeMessageFilePath,
} from "./message-files";

test("a photo path is an image and a PDF keeps its filename", () => {
  assert.deepEqual(describeAttachment("bcbe3af0-d2e7-4bd6-8f6e-eba6cec5000d/749652bb-6d90-46ec-b033-bfb931539d95.jpg"), {
    name: "749652bb-6d90-46ec-b033-bfb931539d95.jpg",
    kind: "image",
    typeLabel: "JPEG image",
  });
  assert.deepEqual(describeAttachment("thread/note.pdf"), {
    name: "note.pdf",
    kind: "file",
    typeLabel: "PDF",
  });
  assert.equal(describeAttachment("thread/scan.png").kind, "image");
  assert.equal(describeAttachment("thread/readme").typeLabel, "File");
});

test("several files stay with the message that sent them", () => {
  const files = [
    { messageId: "one", name: "a.jpg" },
    { messageId: "two", name: "b.pdf" },
    { messageId: "one", name: "c.png" },
    { messageId: null, name: "loose.pdf" },
  ];
  assert.deepEqual(
    attachmentsForMessage(files, "one").map((file) => file.name),
    ["a.jpg", "c.png"],
  );
  assert.deepEqual(attachmentsForMessage(files, "missing"), []);
});

test("Pickuply messages are not offered for deletion", () => {
  assert.equal(canDeleteParticipantMessage("Victoria"), true);
  assert.equal(canDeleteParticipantMessage("You"), false);
  assert.equal(canDeleteParticipantMessage("Pickuply"), false);
});

test("delete errors stay plain and a conversation path cannot leave the message bucket", () => {
  assert.equal(deleteMessageError("that message is already deleted"), "That message is already deleted.");
  assert.equal(deleteMessageError("admin required"), "Only an admin can delete a message.");
  assert.equal(deleteMessageError("only a customer or driver message can be deleted"), "Only a customer or driver message can be deleted.");
  assert.equal(deleteMessageError("that message was not found"), "That message was not found.");
  assert.equal(deleteMessageError("permission denied"), "That message could not be deleted.");
  assert.equal(safeMessageFilePath("bcbe3af0-d2e7-4bd6-8f6e-eba6cec5000d/photo.jpg"), true);
  assert.equal(safeMessageFilePath("../job-photos/proof.jpg"), false);
  assert.equal(safeMessageFilePath("proof.jpg"), false);
});
