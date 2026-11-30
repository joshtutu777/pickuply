"use client";

import { useState } from "react";
import { answerDetailRequest } from "@/app/jobs/actions";
import { UploadPicker } from "@/components/upload-picker";
import { detailPhotoBatch, photoPrepareBatchSize } from "@/lib/constants";
import { compressImage, imageAccept } from "@/lib/photos";
import { createClient } from "@/lib/supabase/client";

type FailedUpload = {
  key: string;
  name: string;
  file: File;
  path?: string;
  previewUrl: string;
  message: string;
};

const labels: Record<string, string> = {
  stairs: "Stairs",
  size: "Item size",
  pieces: "Number of pieces",
  item_value: "Approximate item value",
  access_notes: "Access notes",
  photos: "Another photo",
};

export function DetailReply({
  jobId,
  items,
  note,
}: {
  jobId: string;
  items: string[];
  note: string;
}) {
  const [photoError, setPhotoError] = useState("");
  const [photoCount, setPhotoCount] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [status, setStatus] = useState("");
  const [failedUploads, setFailedUploads] = useState<FailedUpload[]>([]);
  const [activePreviews, setActivePreviews] = useState<string[]>([]);
  const asked = items.filter((item) => labels[item]);

  async function uploadOne(file: File, existingPath?: string): Promise<void> {
    const supabase = createClient();
    const path = existingPath ?? `${jobId}/request/${crypto.randomUUID()}.jpg`;
    if (!existingPath) {
      const blob = await compressImage(file);
      const uploaded = await supabase.storage.from("job-photos").upload(path, blob, {
        contentType: "image/jpeg",
        upsert: false,
      });
      if (uploaded.error) throw new Error("A photo didn't upload. Try again.");
    }
    const attached = await supabase.rpc("attach_request_photo", {
      target_job_id: jobId,
      target_path: path,
    });
    if (attached.error) throw Object.assign(new Error("A photo didn't upload. Try again."), { path });
  }

  async function addPhotos(list: FileList | File[] | null) {
    const incoming = Array.from(list ?? []);
    if (incoming.length === 0 || uploading) return;
    const files = incoming.slice(0, detailPhotoBatch);
    const overLimit = incoming.length > detailPhotoBatch;
    const limitMessage = overLimit ? `You can add up to ${detailPhotoBatch} photos at a time.` : "";
    const previews = files.map((file) => ({ file, url: URL.createObjectURL(file) }));
    setActivePreviews(previews.map((item) => item.url));
    setUploading(true);
    setPhotoError(limitMessage);
    const failed: FailedUpload[] = [];
    try {
      for (let index = 0; index < files.length; index += 1) {
        const file = files[index];
        setStatus(`Uploading photo ${index + 1} of ${files.length}…`);
        try {
          await uploadOne(file);
          setPhotoCount((count) => count + 1);
          if ((index + 1) % photoPrepareBatchSize === 0 && index + 1 < files.length) {
            await new Promise((resolve) => window.setTimeout(resolve, 0));
          }
        } catch (error) {
          const path = error && typeof error === "object" && "path" in error && typeof error.path === "string" ? error.path : undefined;
          failed.push({
            key: crypto.randomUUID(),
            name: file.name || "Photo",
            file,
            path,
            previewUrl: previews[index]?.url ?? "",
            message: error instanceof Error ? error.message : "A photo didn't upload. Try again.",
          });
        }
      }
    } finally {
      for (const item of previews) {
        if (!failed.some((entry) => entry.previewUrl === item.url)) URL.revokeObjectURL(item.url);
      }
      setActivePreviews([]);
      setUploading(false);
      setStatus("");
    }
    if (failed.length === 0) {
      const stillWaiting =
        failedUploads.length > 0
          ? `${failedUploads.length} ${failedUploads.length === 1 ? "photo" : "photos"} still need another try.`
          : "";
      setPhotoError([limitMessage, stillWaiting].filter(Boolean).join(" "));
      return;
    }
    setFailedUploads((current) => [...current, ...failed]);
    const failureMessage =
      failed.length === files.length
        ? failed[0]?.message || "A photo didn't upload. Try again."
        : `${failed.length} ${failed.length === 1 ? "photo" : "photos"} didn't upload. The others were added. ${failed[0]?.message ?? ""}`.trim();
    setPhotoError([limitMessage, failureMessage].filter(Boolean).join(" "));
  }

  async function retryUpload(item: FailedUpload) {
    if (uploading) return;
    setUploading(true);
    setStatus("Uploading your photo…");
    try {
      await uploadOne(item.file, item.path);
      setPhotoCount((count) => count + 1);
      const remaining = failedUploads.filter((entry) => entry.key !== item.key);
      setFailedUploads(remaining);
      URL.revokeObjectURL(item.previewUrl);
      setPhotoError(
        remaining.length
          ? `${remaining.length} ${remaining.length === 1 ? "photo" : "photos"} still need another try.`
          : "",
      );
    } catch (error) {
      const path = error && typeof error === "object" && "path" in error && typeof error.path === "string" ? error.path : item.path;
      const message = error instanceof Error ? error.message : "A photo didn't upload. Try again.";
      setFailedUploads((current) => current.map((entry) => (entry.key === item.key ? { ...entry, path, message } : entry)));
      setPhotoError(message);
    } finally {
      setUploading(false);
      setStatus("");
    }
  }

  function removeFailedUpload(item: FailedUpload) {
    const remaining = failedUploads.filter((entry) => entry.key !== item.key);
    setFailedUploads(remaining);
    URL.revokeObjectURL(item.previewUrl);
    setPhotoError(
      remaining.length
        ? `${remaining.length} ${remaining.length === 1 ? "photo" : "photos"} still need another try.`
        : "",
    );
  }

  return (
    <form id="details" action={answerDetailRequest} className="mx-auto mt-6 w-full max-w-xl space-y-4 px-4">
      <h2 className="text-xl font-semibold text-ink">Pickuply needs a few details</h2>
      {note ? <p className="text-base text-ink">{note}</p> : null}
      <ul className="list-disc space-y-1 pl-5 text-base text-ink">
        {asked.map((item) => (
          <li key={item}>{labels[item]}</li>
        ))}
      </ul>
      <input type="hidden" name="jobId" value={jobId} />
      {asked.includes("stairs") ? (
        <div className="grid gap-3">
          <label className="block text-base font-semibold text-ink" htmlFor="stairs-pickup">
            Stairs at pickup
            <select id="stairs-pickup" name="stairsPickup" className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4">
              <option value="">Skip</option>
              <option value="0">None</option>
              <option value="1">1 flight</option>
              <option value="2">2 flights</option>
              <option value="3">3+ flights</option>
            </select>
          </label>
          <label className="block text-base font-semibold text-ink" htmlFor="stairs-dropoff">
            Stairs at drop-off
            <select id="stairs-dropoff" name="stairsDropoff" className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4">
              <option value="">Skip</option>
              <option value="0">None</option>
              <option value="1">1 flight</option>
              <option value="2">2 flights</option>
              <option value="3">3+ flights</option>
            </select>
          </label>
        </div>
      ) : null}
      {asked.includes("size") ? (
        <label className="block text-base font-semibold text-ink" htmlFor="detail-size">
          Item size
          <select id="detail-size" name="size" className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4">
            <option value="">Skip</option>
            <option value="small">Small</option>
            <option value="medium">Medium</option>
            <option value="large">Large</option>
            <option value="xl">Extra large</option>
          </select>
        </label>
      ) : null}
      {asked.includes("pieces") ? (
        <label className="block text-base font-semibold text-ink" htmlFor="detail-pieces">
          Number of pieces
          <input id="detail-pieces" name="pieces" inputMode="numeric" className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4" />
        </label>
      ) : null}
      {asked.includes("item_value") ? (
        <label className="block text-base font-semibold text-ink" htmlFor="detail-value">
          Approximate item value in dollars
          <input id="detail-value" name="itemValue" inputMode="decimal" className="mt-2 min-h-12 w-full rounded-2xl border border-line px-4" />
        </label>
      ) : null}
      {asked.includes("access_notes") ? (
        <label className="block text-base font-semibold text-ink" htmlFor="detail-access">
          Access notes
          <textarea id="detail-access" name="accessNotes" className="mt-2 min-h-24 w-full rounded-2xl border border-line px-4 py-3" />
        </label>
      ) : null}
      {asked.includes("photos") ? (
        <UploadPicker
          id="detail-photos"
          accept={imageAccept}
          multiple
          clearAfter
          disabled={uploading}
          busy={uploading}
          busyLabel={status || "Preparing your photo…"}
          error={photoError || null}
          label="Add photos"
          kinds="Camera or photo library"
          onChange={(files) => void addPhotos(files)}
        />
      ) : null}
      {activePreviews.length > 0 ? (
        <ul className="grid grid-cols-3 gap-2">
          {activePreviews.map((url) => (
            <li key={url}>
              {/* Local preview while this photo uploads. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={url} alt="" className="aspect-square w-full rounded-2xl object-cover" />
            </li>
          ))}
        </ul>
      ) : null}
      {failedUploads.length > 0 ? (
        <ul className="grid gap-2">
          {failedUploads.map((item) => (
            <li key={item.key} className="rounded-2xl bg-paper-raised p-3 ring-1 ring-line">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={item.previewUrl} alt="" className="aspect-square w-24 rounded-2xl object-cover" />
              <p className="mt-2 text-sm font-semibold text-ink">{item.name}</p>
              <p className="mt-1 text-sm text-danger">{item.message}</p>
              <div className="mt-2 flex gap-2">
                <button
                  type="button"
                  className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-4 text-sm font-semibold text-white"
                  onClick={() => void retryUpload(item)}
                >
                  Try this photo again
                </button>
                <button
                  type="button"
                  className="inline-flex min-h-12 items-center justify-center rounded-full px-4 text-sm font-semibold text-ink underline"
                  onClick={() => removeFailedUpload(item)}
                >
                  Remove
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
      {status ? (
        <p role="status" className="text-base text-ink">
          {status}
        </p>
      ) : null}
      {photoCount > 0 ? <p className="text-base text-ink">{photoCount} photo{photoCount === 1 ? "" : "s"} added.</p> : null}
      <label className="block text-base font-semibold text-ink" htmlFor="detail-message">
        Your answer
        <textarea id="detail-message" name="message" className="mt-2 min-h-24 w-full rounded-2xl border border-line px-4 py-3" />
      </label>
      <button
        type="submit"
        disabled={uploading || failedUploads.length > 0}
        className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white"
      >
        Send answers
      </button>
    </form>
  );
}
