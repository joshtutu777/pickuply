"use client";

import { useEffect, useId, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  bookingChatStorageKey,
  bookingDismissEffect,
  bookingMessageHasAddedDetail,
  bookingSendBlocked,
  bookingSendFollowUp,
  submitBookingMessage,
  suggestedDriverMessage,
} from "@/lib/jobs/booking-chat";
import { containsContact } from "@/lib/messages/contact";

export function BookingConfirmed({
  jobId,
  driverName,
  threadId,
}: {
  jobId: string;
  driverName: string | null;
  threadId: string | null;
}) {
  const router = useRouter();
  const titleId = useId();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(() => suggestedDriverMessage(driverName));
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const warning = containsContact(text);
  const needsDetail = !bookingMessageHasAddedDetail(text, driverName);
  const blocked = bookingSendBlocked({
    text,
    driverName,
    threadId,
    sending,
    hasContact: warning,
  });

  useEffect(() => {
    try {
      if (sessionStorage.getItem(bookingChatStorageKey(jobId)) === "done") return;
    } catch {
      // A blocked storage API should still show the optional prompt.
    }
    setOpen(true);
  }, [jobId]);

  function remember() {
    const effect = bookingDismissEffect();
    if (!effect.closePrompt || effect.messageSent || effect.bookingChanged || effect.priceChanged) return;
    try {
      sessionStorage.setItem(bookingChatStorageKey(jobId), "done");
    } catch {
      // Closing the prompt does not depend on storage.
    }
    setOpen(false);
  }

  async function send() {
    if (sendingRef.current || blocked) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    const result = await submitBookingMessage({
      text,
      driverName,
      threadId,
      sending: false,
      hasContact: warning,
      post: async (targetThread, body) => {
        const response = await fetch(`/api/messages/${targetThread}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ body }),
        });
        return response.ok;
      },
    });
    sendingRef.current = false;
    setSending(false);
    if (result === "failed") {
      setError("That message could not be sent. You can try again.");
      return;
    }
    if (bookingSendFollowUp(result) === "chat") {
      remember();
      window.location.hash = "messages";
      router.refresh();
    }
  }

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-ink/40 p-4 sm:items-center">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="max-h-[calc(100dvh-2rem)] w-full max-w-xl overflow-y-auto rounded-3xl bg-paper p-4 shadow-lg ring-1 ring-line"
      >
        <h2 id={titleId} className="font-display text-2xl font-semibold tracking-tight text-ink">
          Booking confirmed
        </h2>
        <p className="mt-2 text-base text-ink">
          {driverName ? `${driverName} is booked.` : "Your driver is booked."} Add the exact pickup and drop-off
          addresses, access instructions, whether you need help loading, and any special vehicle requirements.
        </p>
        <p className="mt-2 text-base text-muted">
          This message is optional. Nothing is sent unless you tap Send message, and sending it does not change the
          booking or the price.
        </p>
        <label className="mt-3 block text-base font-semibold text-ink" htmlFor={`${titleId}-message`}>
          Message to your driver
          <textarea
            id={`${titleId}-message`}
            value={text}
            onChange={(event) => setText(event.target.value)}
            rows={9}
            maxLength={1000}
            className="mt-2 min-h-52 w-full rounded-2xl border border-line bg-paper-raised px-4 py-3 text-base font-normal"
          />
        </label>
        {needsDetail ? (
          <p className="mt-2 text-base text-muted">Add at least one detail before sending.</p>
        ) : null}
        {warning ? (
          <p role="alert" className="mt-2 text-base text-danger">
            Remove the phone number or email before sending. Pickuply keeps contact details off the chat.
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="mt-2 text-base text-danger">
            {error}
          </p>
        ) : null}
        <div className="mt-3 grid gap-2">
          <button
            type="button"
            disabled={blocked}
            onClick={() => void send()}
            className="inline-flex min-h-14 w-full items-center justify-center rounded-full bg-brand px-6 text-lg font-semibold text-white disabled:opacity-60"
          >
            {sending ? "Sending…" : "Send message"}
          </button>
          <button
            type="button"
            onClick={remember}
            className="inline-flex min-h-12 w-full items-center justify-center rounded-full px-6 text-base font-semibold text-ink"
          >
            Not now
          </button>
        </div>
      </div>
    </div>
  );
}
