import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { containsContact } from "../messages/contact";
import {
  bookingChatStorageKey,
  bookingDismissEffect,
  bookingMessageHasAddedDetail,
  bookingSendFollowUp,
  submitBookingMessage,
  suggestedDriverMessage,
} from "./booking-chat";

test("the booking template fills in only the driver name", () => {
  const text = suggestedDriverMessage("Alex");
  assert.equal(
    text,
    `Hi Alex! Here are my delivery details:

Pickup address:
Drop-off address:
Preferred pickup time:
Item details:
Additional instructions:`,
  );
  assert.equal(containsContact(text), false);
  assert.doesNotMatch(text, /\d{5}/);
});

test("a missing driver name leaves the greeting blank", () => {
  const text = suggestedDriverMessage("  ");
  assert.match(text, /^Hi! Here are my delivery details:/);
  assert.match(text, /Pickup address:\nDrop-off address:/);
  assert.equal(containsContact(text), false);
});

test("dismissing the prompt is remembered per job", () => {
  assert.equal(bookingChatStorageKey("job-1"), "pickuply-booking-chat:job-1");
});

test("send stays off until the customer adds a detail", () => {
  const template = suggestedDriverMessage("Alex");
  assert.equal(bookingMessageHasAddedDetail(template, "Alex"), false);
  assert.equal(bookingMessageHasAddedDetail(`${template}   `, "Alex"), false);
  assert.equal(bookingMessageHasAddedDetail(template.replace("Additional instructions:", ""), "Alex"), false);
  assert.equal(bookingMessageHasAddedDetail(template.replace("Pickup address:", "Pickup address: 100 Main Street"), "Alex"), true);
  assert.equal(bookingMessageHasAddedDetail("The sofa is ready at the side door.", "Alex"), true);
});

test("a second click is ignored while the first send is still running", async () => {
  const text = suggestedDriverMessage("Alex").replace("Pickup address:", "Pickup address: 100 Main Street");
  let calls = 0;
  let release: () => void = () => undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const first = submitBookingMessage({
    text,
    driverName: "Alex",
    threadId: "thread-1",
    sending: false,
    hasContact: false,
    post: async () => {
      calls += 1;
      await pending;
      return true;
    },
  });
  const second = await submitBookingMessage({
    text,
    driverName: "Alex",
    threadId: "thread-1",
    sending: true,
    hasContact: false,
    post: async () => {
      calls += 1;
      return true;
    },
  });
  assert.equal(second, "ignored");
  release();
  assert.equal(await first, "sent");
  assert.equal(calls, 1);
  assert.equal(bookingSendFollowUp("sent"), "chat");
});

test("a failed send can be retried and only success opens the chat", async () => {
  const text = suggestedDriverMessage("Alex").replace("Item details:", "Item details: one sofa");
  let attempt = 0;
  const post = async () => {
    attempt += 1;
    if (attempt === 1) return false;
    return true;
  };
  const failed = await submitBookingMessage({
    text,
    driverName: "Alex",
    threadId: "thread-1",
    sending: false,
    hasContact: false,
    post,
  });
  assert.equal(failed, "failed");
  assert.equal(bookingSendFollowUp(failed), "stay");
  const sent = await submitBookingMessage({
    text,
    driverName: "Alex",
    threadId: "thread-1",
    sending: false,
    hasContact: false,
    post,
  });
  assert.equal(sent, "sent");
  assert.equal(bookingSendFollowUp(sent), "chat");
  assert.equal(attempt, 2);
});

test("closing the prompt does not send a message or change the booking", () => {
  const effect = bookingDismissEffect();
  assert.equal(effect.closePrompt, true);
  assert.equal(effect.messageSent, false);
  assert.equal(effect.bookingChanged, false);
  assert.equal(effect.priceChanged, false);
  const modal = readFileSync(new URL("../../components/request/booking-confirmed.tsx", import.meta.url), "utf8");
  const route = readFileSync(new URL("../../app/api/messages/[threadId]/route.ts", import.meta.url), "utf8");
  assert.match(modal, /\/api\/messages\//);
  assert.match(route, /queueMessageAlert/);
  assert.match(route, /saveThenNotify/);
  assert.doesNotMatch(modal, /startCheckout|advanceJob|respondToQuote/);
});
