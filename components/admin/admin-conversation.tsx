"use client";

import { MoreHorizontal } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState, type FormEvent } from "react";
import { deleteAdminMessage } from "@/app/admin/messages/actions";
import {
  attachmentsForMessage,
  canDeleteParticipantMessage,
  type AttachmentKind,
} from "@/lib/admin/message-files";
import { containsContact } from "@/lib/messages/contact";
import { startVisiblePoll } from "@/lib/ui/visible-poll";
import { sniffImage, isPdf } from "@/lib/images/sniff";
import { compressImage, imageAccept } from "@/lib/photos";
import { createClient } from "@/lib/supabase/client";

export type AdminChatMessage = {
  id: string;
  body: string;
  created_at: string;
  sender_name: string;
  seen?: boolean;
  action_href?: string | null;
};

export type AdminChatFile = {
  id: string;
  messageId: string | null;
  name: string;
  kind: AttachmentKind;
  typeLabel: string;
  url: string | null;
};

export function AdminConversation({
  threadId,
  initialMessages,
  initialFiles,
  closesAt,
  filesUnavailable,
}: {
  threadId: string;
  initialMessages: AdminChatMessage[];
  initialFiles: AdminChatFile[];
  closesAt: string | null;
  filesUnavailable: boolean;
}) {
  const router = useRouter();
  const [messages, setMessages] = useState(initialMessages);
  const [files, setFiles] = useState(initialFiles);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fileStatus, setFileStatus] = useState("");
  const [menuId, setMenuId] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [failedFiles, setFailedFiles] = useState<Record<string, boolean>>({});
  const [openPhoto, setOpenPhoto] = useState<AdminChatFile | null>(null);
  const warning = containsContact(text);
  const closed = Boolean(closesAt && closesAt <= new Date().toISOString());
  const titleId = useId();

  useEffect(() => {
    setMessages(initialMessages);
    setFiles(initialFiles);
  }, [initialMessages, initialFiles]);

  useEffect(() => {
    return startVisiblePoll(10_000, async () => {
      const response = await fetch(`/api/messages/${threadId}`);
      if (!response.ok) return false;
      const payload = (await response.json()) as { messages?: AdminChatMessage[]; attachments?: AdminChatFile[] };
      if (!payload.messages) return true;
      const incoming = payload.messages;
      let changed = false;
      setMessages((current) => {
        changed =
          current.length !== incoming.length ||
          current.some((message, index) => message.id !== incoming[index]?.id || message.body !== incoming[index]?.body);
        return incoming;
      });
      if (payload.attachments) setFiles(payload.attachments);
      if (changed) router.refresh();
      return true;
    });
  }, [router, threadId]);

  useEffect(() => {
    if (!openPhoto) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenPhoto(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openPhoto]);

  async function removeMessage(messageId: string) {
    setPendingId(messageId);
    setError(null);
    const result = await deleteAdminMessage(messageId);
    setPendingId(null);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    setConfirmId(null);
    setMenuId(null);
    setMessages((current) => current.filter((message) => message.id !== messageId));
    setFiles((current) => current.filter((file) => file.messageId !== messageId));
    router.refresh();
  }

  async function addFile(file: File) {
    const header = new Uint8Array(await file.slice(0, Math.min(file.size, 64)).arrayBuffer());
    const image = sniffImage(header) != null;
    const pdf = isPdf(header);
    if (!image && !pdf) {
      setError("Choose a photo or a PDF.");
      return;
    }
    if (pdf && file.size > 5_000_000) {
      setError("Choose a PDF under 5 MB.");
      return;
    }
    setFileStatus(image ? "Preparing your photo…" : "");
    setError(null);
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
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "That file could not be sent.");
    } finally {
      setFileStatus("");
    }
  }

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
    const payload = (await response.json()) as { messages?: AdminChatMessage[] };
    if (payload.messages) setMessages(payload.messages);
    setText("");
    router.refresh();
  }

  const looseFiles = files.filter((file) => file.messageId == null);

  return (
    <section className="mt-6" aria-label="Messages">
      <h2 className="text-lg font-semibold text-ink">Messages</h2>
      {filesUnavailable ? (
        <p role="alert" className="mt-2 text-base text-danger">
          Files in this conversation could not be loaded. The messages are still here.
        </p>
      ) : null}
      {messages.length === 0 ? <p className="mt-2 text-base text-muted">No messages yet.</p> : null}
      <ul className="mt-3 grid gap-2">
        {messages.map((message) => {
          const messageFiles = attachmentsForMessage(files, message.id);
          const canDelete = canDeleteParticipantMessage(message.sender_name);
          return (
            <li key={message.id} className="rounded-2xl bg-paper-raised px-4 py-3 ring-1 ring-line">
              <div className="flex items-start justify-between gap-3">
                <p className="text-sm font-semibold text-muted">{message.sender_name}</p>
                {canDelete ? (
                  <div className="relative">
                    <button
                      type="button"
                      aria-haspopup="menu"
                      aria-expanded={menuId === message.id}
                      aria-label={`Message actions for ${message.sender_name}`}
                      onClick={() => {
                        setMenuId((current) => (current === message.id ? null : message.id));
                        setConfirmId(null);
                      }}
                      className="inline-flex size-12 items-center justify-center rounded-full text-ink hover:bg-paper"
                    >
                      <MoreHorizontal aria-hidden="true" className="size-5" />
                    </button>
                    {menuId === message.id && confirmId !== message.id ? (
                      <div role="menu" className="absolute right-0 z-10 mt-1 min-w-44 rounded-2xl bg-paper p-2 shadow-lg ring-1 ring-line">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => setConfirmId(message.id)}
                          className="flex min-h-12 w-full items-center rounded-xl px-3 text-left font-semibold text-danger"
                        >
                          Delete message
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </div>
              <p className="whitespace-pre-wrap text-base text-ink">{message.body}</p>
              {messageFiles.length > 0 ? (
                <ul className="mt-3 grid gap-3">
                  {messageFiles.map((file) => (
                    <li key={file.id} className="min-w-0">
                      <AdminFile
                        file={file}
                        failed={failedFiles[file.id] === true}
                        onFail={() => setFailedFiles((current) => ({ ...current, [file.id]: true }))}
                        onOpen={() => setOpenPhoto(file)}
                        onRefresh={() => router.refresh()}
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
              {confirmId === message.id ? (
                <div className="mt-3 rounded-2xl bg-paper p-3 ring-1 ring-line" role="alertdialog" aria-label="Delete this message">
                  <p className="text-base text-ink">
                    Delete this message? The customer and driver will no longer see it. A copy stays in the admin audit record.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      disabled={pendingId === message.id}
                      onClick={() => void removeMessage(message.id)}
                      className="inline-flex min-h-12 items-center justify-center rounded-full bg-danger px-5 font-semibold text-white disabled:opacity-60"
                    >
                      {pendingId === message.id ? "Deleting…" : "Delete message"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmId(null)}
                      className="inline-flex min-h-12 items-center justify-center rounded-full border border-line px-5 font-semibold text-ink"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              ) : null}
              <p className="text-sm text-muted">
                {new Date(message.created_at).toLocaleString()}
                {message.seen ? " · Seen" : ""}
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
                <AdminFile
                  file={file}
                  failed={failedFiles[file.id] === true}
                  onFail={() => setFailedFiles((current) => ({ ...current, [file.id]: true }))}
                  onOpen={() => setOpenPhoto(file)}
                  onRefresh={() => router.refresh()}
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
      {error ? (
        <p role="alert" className="mt-3 text-base text-danger">
          {error}
        </p>
      ) : null}
      {closed ? (
        <p className="mt-3 text-base text-muted">This conversation is closed.</p>
      ) : (
        <form onSubmit={(event) => void send(event)} className="mt-3 grid gap-2">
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
          <label className="text-base font-semibold text-ink" htmlFor={`file-${threadId}`}>
            Photo or PDF
            <input
              id={`file-${threadId}`}
              type="file"
              accept={`${imageAccept},application/pdf,.pdf`}
              className="mt-2 block w-full text-base font-normal"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void addFile(file);
                event.target.value = "";
              }}
            />
          </label>
          {fileStatus ? <p role="status" className="text-base text-ink">{fileStatus}</p> : null}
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

function AdminFile({
  file,
  failed,
  onFail,
  onOpen,
  onRefresh,
}: {
  file: AdminChatFile;
  failed: boolean;
  onFail: () => void;
  onOpen: () => void;
  onRefresh: () => void;
}) {
  if (file.kind === "image" && file.url && !failed) {
    return (
      <button type="button" onClick={onOpen} className="block max-w-full text-left" aria-label={`View ${file.typeLabel}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={file.url}
          alt="Photo sent in this conversation"
          className="max-h-80 w-full rounded-2xl object-contain"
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
          <p className="mt-1 text-base text-muted">This file is unavailable. Refresh the page for a new link.</p>
          <button type="button" onClick={onRefresh} className="inline-flex min-h-12 items-center font-semibold text-brand">
            Refresh
          </button>
        </>
      )}
    </div>
  );
}
