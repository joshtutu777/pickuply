import assert from "node:assert/strict";
import test from "node:test";
import { detailPhotoBatch, maxPhotos, photoPrepareRequestBytes, photoSourceMaxBytes } from "./constants";
import { browserResizeBeforeUpload, photoSelectionMessage, prepareStoredPhoto } from "./photos";

test("a phone HEIC picture is resized before it is sent to the server", () => {
  assert.equal(browserResizeBeforeUpload("heif", 800_000), true);
  assert.equal(browserResizeBeforeUpload("jpeg", photoPrepareRequestBytes), false);
  assert.equal(browserResizeBeforeUpload("jpeg", photoPrepareRequestBytes + 1), true);
  assert.equal(browserResizeBeforeUpload("png", 200_000), false);
});

test("a new request accepts 20 photos and a later selection accepts 10", () => {
  assert.equal(maxPhotos, 20);
  assert.equal(detailPhotoBatch, 10);
  assert.equal(
    photoSelectionMessage({ prepared: 20, failures: [], overLimit: true, max: maxPhotos }),
    "You can add up to 20 photos.",
  );
});

test("one failed photo stays visible when another photo in the same selection is ready", () => {
  const message = photoSelectionMessage({
    prepared: 2,
    failures: ["That photo is too large. Take a new picture instead."],
    overLimit: false,
    max: 8,
  });
  assert.equal(message?.includes("couldn't be prepared"), true);
  assert.equal(message?.includes("too large"), true);
  assert.equal(photoSelectionMessage({ prepared: 1, failures: [], overLimit: false, max: 8 }), null);
});

test("a phone-sized picture is not refused before it can be resized when conversion is on", async () => {
  const file = new File([new Uint8Array(6 * 1024 * 1024)], "license.jpg", { type: "image/jpeg" });
  await assert.rejects(
    () => prepareStoredPhoto(file, "photo", true),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message.includes("too large"), false);
      return true;
    },
  );
});

test("the previous upload path still refuses a photo over 5 MB when conversion is off", async () => {
  const file = new File([new Uint8Array(6 * 1024 * 1024)], "license.jpg", { type: "image/jpeg" });
  await assert.rejects(() => prepareStoredPhoto(file, "photo", false), /Each photo must be 5 MB or smaller/);
});

test("an enormous picture is refused", async () => {
  const file = new File([new Uint8Array(photoSourceMaxBytes + 1)], "huge.jpg", { type: "image/jpeg" });
  await assert.rejects(() => prepareStoredPhoto(file), /That photo is too large/);
});
