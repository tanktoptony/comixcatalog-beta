import test from "node:test";
import assert from "node:assert/strict";
import { canEditMessage, editedBody, editMinutesLeft, MESSAGE_EDIT_WINDOW_MS } from "./messageEdit.js";

const NOW = Date.parse("2026-12-17T03:55:00Z");
const mine = { sender_id: "me", is_system: false, order_id: null, created_at: "2026-12-17T03:53:20Z" };

test("the sender can edit a fresh message", () => {
  assert.equal(canEditMessage(mine, "me", NOW), true);
});

test("nobody else, no system notes, no order threads", () => {
  assert.equal(canEditMessage(mine, "them", NOW), false);
  assert.equal(canEditMessage({ ...mine, is_system: true }, "me", NOW), false);
  assert.equal(canEditMessage({ ...mine, order_id: "o1" }, "me", NOW), false);
  assert.equal(canEditMessage(null, "me", NOW), false);
  assert.equal(canEditMessage(mine, null, NOW), false);
  assert.equal(canEditMessage({ ...mine, created_at: "junk" }, "me", NOW), false);
});

test("the window closes after 15 minutes", () => {
  const sent = Date.parse(mine.created_at);
  assert.equal(canEditMessage(mine, "me", sent + MESSAGE_EDIT_WINDOW_MS), true);
  assert.equal(canEditMessage(mine, "me", sent + MESSAGE_EDIT_WINDOW_MS + 1), false);
  assert.equal(editMinutesLeft(mine, sent + 60 * 1000), 14);
  assert.equal(editMinutesLeft(mine, sent + MESSAGE_EDIT_WINDOW_MS + 1), 0);
});

test("a little clock skew doesn't lock the sender out", () => {
  const sent = Date.parse(mine.created_at);
  assert.equal(canEditMessage(mine, "me", sent - 30 * 1000), true);
  assert.equal(canEditMessage(mine, "me", sent - 5 * 60 * 1000), false);
});

test("edited body rules", () => {
  assert.deepEqual(editedBody("  I was looking  ", "I were looking"), { body: "I was looking" });
  assert.deepEqual(editedBody("   ", "x"), { error: "Message can't be empty." });
  assert.deepEqual(editedBody("x".repeat(4001), "x"), { error: "Message is too long." });
  assert.deepEqual(editedBody("same ", "same"), { error: "Nothing changed." });
  assert.deepEqual(editedBody(42, "x"), { error: "Message can't be empty." });
});
