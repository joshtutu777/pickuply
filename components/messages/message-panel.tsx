"use client";

import { useEffect, useId, useState, useSyncExternalStore, type FormEvent } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { containsContact } from "@/lib/messages/contact";
import { filesForMessage, looseConversationFiles, type ConversationFile } from "@/lib/messages/conversation-files";
import { startVisiblePoll } from "@/lib/ui/visible-poll";
import { UploadPicker } from "@/components/upload-picker";
import { compressImage, imageAccept } from "@/lib/photos";
import { isPdf, sniffImage } from "@/lib/images/sniff";
import { createClient } from "@/lib/supabase/client";

export type ChatMessage = {
  id: string;
  body: string;
  created_at: string;
  mine: boolean;
  sender_name: string;
  seen?: boolean;
  action_href?: string | null;
};

export type ChatFile = ConversationFile;

const quickReplies = ["On my way", "Running 10 minutes late", "I'm outside", "Can't find the entrance"];

function emptySubscribe(): () => void {
  return () => undefined;
}

let messageClock = "";

function messageClockSnapshot(): string {
  if (messageClock.length === 0) messageClock = new Date().toISOString();
  return messageClock;
}

export function MessagePanel({
  threadId,
  initial,
  closesAt,
  showQuickReplies = false,
  attachments = [],
  reportHref = "/help",
}: {
  threadId: string;
  initial: ChatMessage[];
  closesAt: string | null;
  showQuickReplies?: boolean;
  attachments?: ChatFile[];
  reportHref?: string;
}) {
  const router = useRouter();
  const titleId = useId();
  const [messages, setMessages] = useState(initial);
  const [files, setFiles] = useState(attachments);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fileStatus, setFileStatus] = useState("");
  const [failedFiles, setFailedFiles] = useState<Record<string, boolean>>({});
  const [openPhoto, setOpenPhoto] = useState<ChatFile | null>(null);
  const [retryFile, setRetryFile] = useState<File | null>(null);
  const warning = containsContact(text);
  const nowIso = useSyncExternalStore(emptySubscribe, messageClockSnapshot, () => "");
  const closed = Boolean(closesAt && nowIso.length > 0 && closesAt <= nowIso);
  const lastMine = [...messages].reverse().find((message) => message.mine);
  const looseFiles = looseConversationFiles(files);

  function applyPayload(payload: { messages?: ChatMessage[]; attachments?: ChatFile[] }) {
    if (payload.messages) setMessages(payload.messages);
    if (payload.attachments) {
      setFiles(payload.attachments);
      setFailedFiles({});
    }
  }

  async function refreshConversation() {
    const response = await fetch(`/api/messages/${threadId}`);
    if (!response.ok) return false;
    const payload = (await response.json()) as { messages?: ChatMessage[]; attachments?: ChatFile[] };
    applyPayload(payload);
    return true;
  }

  async function addFile(file: File) {
    const header = new Uint8Array(await file.slice(0, Math.min(file.size, 64)).arrayBuffer());
    const image = sniffImage(header) != null;
    const pdf = isPdf(header);
    if (!image && !pdf) {
      setError("Choose a photo or a PDF.");
      setRetryFile(null);
      return;
    }
    if (pdf && file.size > 5_000_000) {
      setError("Choose a PDF under 5 MB.");
      setRetryFile(null);
      return;
    }
    setFileStatus(image ? "Preparing your photo…" : "Sending your file…");
    setError(null);
    setRetryFile(file);
    try {
      const body = image ? await compressImage(file) : file;
      const path = `${threadId}/${crypto.randomUUID()}.${image ? "jpg" : "pdf"}`;
      const supabase = createClient();
      const uploaded = await supabase.storage.from("message-files").upload(path, body, {
        upsert: false,
        contentType: image ? "image/jpeg" : "application/pdf",
      });
      if (uploaded.error) {
        setError("That file could not be uploaded.");
        return;
      }
      const registered = await supabase.rpc("register_message_file", {
        target_thread: threadId,
        storage_path: path,
      });
      if (registered.error) {
        setError("That file could not be sent.");
        return;
      }
      setRetryFile(null);
      await refreshConversation();
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That file could not be sent.");
    } finally {
      setFileStatus("");
    }
  }

  useEffect(() => {
    setMessages(initial);
    setFiles(attachments);
  }, [initial, attachments]);

  useEffect(() => {
    return startVisiblePoll(10_000, async () => refreshConversation());
  }, [threadId]);

  useEffect(() => {
    if (!openPhoto) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenPhoto(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openPhoto]);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (warning || closed || text.trim().length === 0) return;
    setError(null);
    const response = await fetch(`/api/messages/${threadId}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ body: text }),
    });
    if (!response.ok) {
      setError("That message could not be sent.");
      return;
    }
    const payload = (await response.json()) as { messages?: ChatMessage[]; attachments?: ChatFile[] };
    applyPayload(payload);
    setText("");
  }

  return (
    <section className="mt-6" aria-label="Messages">
      <h2 className="text-lg font-semibold text-ink">Messages</h2>
      {messages.length === 0 ? <p className="mt-2 text-base text-muted">No messages yet.</p> : null}
      <ul className="mt-3 grid gap-2">
        {messages.map((message) => {
          const messageFiles = filesForMessage(files, message.id);
          return (
            <li key={message.id} className="rounded-2xl bg-paper-raised px-4 py-3 ring-1 ring-line">
              <p className="text-sm font-semibold text-muted">{message.sender_name}</p>
              <p className="whitespace-pre-wrap text-base text-ink">{message.body}</p>
              {messageFiles.length > 0 ? (
                <ul className="mt-3 grid gap-3">
                  {messageFiles.map((file) => (
                    <li key={file.id} className="min-w-0">
                      <ConversationFileView
                        file={file}
                        failed={failedFiles[file.id] === true}
                        onFail={() => setFailedFiles((current) => ({ ...current, [file.id]: true }))}
                        onOpen={() => setOpenPhoto(file)}
                        onRetry={() => void refreshConversation()}
                      />
                    </li>
                  ))}
                </ul>
              ) : null}
              {message.action_href && /^\/jobs\/[0-9a-fA-F-]{36}\/edit$/.test(message.action_href) ? (
                <Link
                  href={message.action_href}
                  className="mt-3 inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white"
                >
                  Add details
                </Link>
              ) : null}
              <p className="text-sm text-muted">
                {new Date(message.created_at).toLocaleString()}
                {message.id === lastMine?.id && message.seen ? " · Seen" : ""}
              </p>
            </li>
          );
        })}
      </ul>
      {looseFiles.length > 0 ? (
        <div className="mt-4">
          <h3 className="text-base font-semibold text-ink">Other files</h3>
          <ul className="mt-2 grid gap-3">
            {looseFiles.map((file) => (
              <li key={file.id}>
                <ConversationFileView
                  file={file}
                  failed={failedFiles[file.id] === true}
                  onFail={() => setFailedFiles((current) => ({ ...current, [file.id]: true }))}
                  onOpen={() => setOpenPhoto(file)}
                  onRetry={() => void refreshConversation()}
                />
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {openPhoto?.url ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/80 p-4"
          onClick={() => setOpenPhoto(null)}
        >
          <div className="grid max-h-[90dvh] w-full max-w-5xl gap-3" onClick={(event) => event.stopPropagation()}>
            <p id={titleId} className="text-base font-semibold text-white">
              {openPhoto.typeLabel}
            </p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={openPhoto.url} alt="Conversation photo at full size" className="max-h-[75dvh] max-w-full object-contain" />
            <div className="flex flex-wrap gap-2">
              <a
                href={openPhoto.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-12 items-center justify-center rounded-full bg-white px-4 font-semibold text-ink"
              >
                Open original
              </a>
              <button
                type="button"
                onClick={() => setOpenPhoto(null)}
                className="inline-flex min-h-12 items-center justify-center rounded-full border border-white px-4 font-semibold text-white"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {closed ? (
        <p className="mt-3 text-base text-muted">
          This conversation is closed. Need help? Visit <Link href="/help" className="font-semibold text-brand">Help</Link> or{" "}
          <Link href={reportHref} className="font-semibold text-brand">Report a problem</Link>
        </p>
      ) : (
        <form onSubmit={(event) => void send(event)} className="mt-3 grid gap-2">
          {showQuickReplies ? (
            <div className="flex flex-wrap gap-2">
              {quickReplies.map((reply) => (
                <button
                  key={reply}
                  type="button"
                  onClick={() => setText(reply)}
                  className="inline-flex min-h-12 items-center rounded-full border border-line bg-paper-raised px-4 text-sm font-semibold"
                >
                  {reply}
                </button>
              ))}
            </div>
          ) : null}
          <label className="text-base font-semibold text-ink" htmlFor={`message-${threadId}`}>
            Message
            <textarea
              id={`message-${threadId}`}
              value={text}
              onChange={(event) => setText(event.target.value)}
              rows={3}
              maxLength={1000}
              className="mt-2 min-h-24 w-full rounded-2xl border border-line bg-paper-raised px-4 py-3 text-base font-normal"
            />
          </label>
          {warning ? (
            <p role="alert" className="text-base text-danger">
              Remove the phone number or email before sending. Pickuply keeps contact details off the chat.
            </p>
          ) : null}
          <UploadPicker
            id={`file-${threadId}`}
            accept={`${imageAccept},application/pdf,.pdf`}
            clearAfter
            label="Add a photo or PDF"
            kinds="Picture or PDF"
            onChange={(filesSelected) => {
              const file = filesSelected?.[0];
              if (file) void addFile(file);
            }}
          />
          {fileStatus ? (
            <p role="status" className="text-base text-ink">
              {fileStatus}
            </p>
          ) : null}
          {error ? (
            <div role="alert" className="grid gap-2">
              <p className="text-base text-danger">{error}</p>
              {retryFile ? (
                <button
                  type="button"
                  onClick={() => void addFile(retryFile)}
                  className="inline-flex min-h-12 items-center justify-center rounded-full border border-line px-5 font-semibold text-ink"
                >
                  Try again
                </button>
              ) : null}
            </div>
          ) : null}
          <button
            type="submit"
            disabled={warning || text.trim().length === 0}
            className="inline-flex min-h-12 items-center justify-center rounded-full bg-brand px-6 font-semibold text-white disabled:opacity-60"
          >
            Send
          </button>
        </form>
      )}
    </section>
  );
}

function ConversationFileView({
  file,
  failed,
  onFail,
  onOpen,
  onRetry,
}: {
  file: ChatFile;
  failed: boolean;
  onFail: () => void;
  onOpen: () => void;
  onRetry: () => void;
}) {
  if (file.kind === "image" && file.url && !failed) {
    return (
      <button type="button" onClick={onOpen} className="block min-h-24 w-full max-w-full text-left" aria-label={`View ${file.typeLabel}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={file.url}
          alt="Photo sent in this conversation"
          className="min-h-24 max-h-80 w-full rounded-2xl bg-paper object-contain"
          onError={onFail}
        />
      </button>
    );
  }

  return (
    <div className="min-w-0">
      <p className="truncate text-base font-semibold text-ink">{file.name}</p>
      <p className="text-sm text-muted">{file.typeLabel}</p>
      {file.url && file.kind === "file" && !failed ? (
        <a href={file.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex min-h-12 items-center font-semibold text-brand">
          View file
        </a>
      ) : (
        <>
          <p className="mt-1 text-base text-muted">This file could not be loaded.</p>
          <button type="button" onClick={onRetry} className="inline-flex min-h-12 items-center font-semibold text-brand">
            Try again
          </button>
        </>
      )}
    </div>
  );
}
