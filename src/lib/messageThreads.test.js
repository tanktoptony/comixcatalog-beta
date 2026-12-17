import assert from "node:assert/strict";
import test from "node:test";
import { firstUnreadId, messageDateLabel, messageTime, shouldStartMessageGroup, summarizeThreads } from "./messageThreads.js";

test("thread summaries keep the latest message and unread count", () => {
  const rows = [
    { id: "1", sender_id: "a", recipient_id: "me", created_at: "2026-01-01T10:00:00Z", read_at: null },
    { id: "2", sender_id: "me", recipient_id: "a", created_at: "2026-01-01T11:00:00Z", read_at: null },
  ];
  const [thread] = summarizeThreads(rows, "me");
  assert.equal(thread.lastMessage.id, "2");
  assert.equal(thread.unread, 1);
});

test("date labels and groups respect calendar days", () => {
  const now = new Date("2026-10-23T12:00:00");
  assert.equal(messageDateLabel("2026-10-23T08:00:00", now), "Today");
  assert.equal(messageDateLabel("2026-10-22T08:00:00", now), "Yesterday");
  assert.equal(shouldStartMessageGroup(
    { sender_id: "a", created_at: "2026-10-23T00:01:00" },
    { sender_id: "a", created_at: "2026-10-22T23:59:00" }
  ), true);
});

test("a group breaks after five quiet minutes and around site notes", () => {
  const a = (at, extra = {}) => ({ sender_id: "a", created_at: `2026-10-23T10:${at}:00`, ...extra });
  assert.equal(shouldStartMessageGroup(a("04"), a("00")), false);
  assert.equal(shouldStartMessageGroup(a("06"), a("00")), true);
  assert.equal(shouldStartMessageGroup(a("01"), a("00", { is_system: true })), true);
  assert.equal(shouldStartMessageGroup(a("01", { is_system: true }), a("00")), true);
  assert.equal(shouldStartMessageGroup({ sender_id: "b", created_at: "2026-10-23T10:01:00" }, a("00")), true);
});

test("the New line starts at the first message you hadn't read", () => {
  const rows = [
    { id: "1", sender_id: "a", recipient_id: "me", read_at: "2026-10-23T10:00:00Z" },
    { id: "2", sender_id: "me", recipient_id: "a", read_at: null },
    { id: "3", sender_id: "a", recipient_id: "me", read_at: null },
    { id: "4", sender_id: "a", recipient_id: "me", read_at: null },
  ];
  assert.equal(firstUnreadId(rows, "me"), "3");
  assert.equal(firstUnreadId(rows.slice(0, 2), "me"), null);
});

test("times read like Slack's", () => {
  assert.equal(messageTime("2026-10-23T13:05:00"), "1:05 PM");
  assert.equal(messageTime("2026-10-23T13:05:00", { short: true }), "1:05");
  assert.equal(messageTime("nope"), "");
});
