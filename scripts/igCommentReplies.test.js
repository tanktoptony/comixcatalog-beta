import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  asksForInvite,
  selectReplyTargets,
  pruneLedger,
  isAccessError,
  run,
  REPLY_TEXT,
} from "./igCommentReplies.js";

const NOW = new Date("2027-01-04T18:00:00Z");
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3600e3).toISOString();

test("asksForInvite matches FOUNDER as a word, any case", () => {
  for (const text of ["FOUNDER", "founder", "Founder!", "founders", "count me in FOUNDER 🙌", "founder."]) {
    assert.equal(asksForInvite(text), true, text);
  }
  for (const text of ["cofounder", "foundry", "found her", "", null, "great video"]) {
    assert.equal(asksForInvite(text), false, String(text));
  }
});

test("selectReplyTargets skips our own, old, answered and duplicate comments", () => {
  const comments = [
    { id: "1", text: "FOUNDER", username: "collector_a", timestamp: hoursAgo(2) },
    { id: "2", text: "FOUNDER", username: "comixcatalog", timestamp: hoursAgo(2) },
    { id: "3", text: "FOUNDER", username: "collector_b", timestamp: hoursAgo(24 * 8) },
    { id: "4", text: "FOUNDER", username: "collector_c", timestamp: hoursAgo(1) },
    { id: "5", text: "love this", username: "collector_d", timestamp: hoursAgo(1) },
    { id: "1", text: "FOUNDER", username: "collector_a", timestamp: hoursAgo(2) },
  ];
  const ledger = { replied: [{ comment_id: "4", at: hoursAgo(1), status: "sent" }] };
  assert.deepEqual(selectReplyTargets(comments, ledger, NOW).map((c) => c.id), ["1"]);
});

test("pruneLedger keeps two weeks", () => {
  const ledger = { replied: [
    { comment_id: "old", at: hoursAgo(24 * 15) },
    { comment_id: "new", at: hoursAgo(24 * 3) },
  ] };
  assert.deepEqual(pruneLedger(ledger, NOW).replied.map((r) => r.comment_id), ["new"]);
});

test("isAccessError flags token and permission errors only", () => {
  assert.equal(isAccessError({ code: 190 }), true);
  assert.equal(isAccessError({ code: 10 }), true);
  assert.equal(isAccessError({ code: 200 }), true);
  assert.equal(isAccessError({ code: 100 }), false);
  assert.equal(isAccessError({ code: 551 }), false);
});

test("reply text has the tagged link and no spots-left count", () => {
  assert.match(REPLY_TEXT, /comixcatalog\.com\/ig\/founder/);
  assert.doesNotMatch(REPLY_TEXT, /\d+\s+(spots|left)/i);
  assert.doesNotMatch(REPLY_TEXT, /—/);
});

function fakeGraph({ sendResult = { recipient_id: "x", message_id: "m" } } = {}) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    const u = String(url);
    const json = (body) => ({ status: 200, text: async () => JSON.stringify(body) });
    if (init?.method === "POST") {
      sent.push(JSON.parse(init.body));
      return json(sendResult);
    }
    if (u.includes("/media?")) return json({ data: [{ id: "m1", timestamp: hoursAgo(5) }, { id: "m0", timestamp: hoursAgo(24 * 30) }] });
    if (u.includes("/m1/comments")) return json({ data: [
      { id: "c1", text: "FOUNDER", username: "collector_a", timestamp: hoursAgo(3) },
      { id: "c2", text: "nice", username: "collector_b", timestamp: hoursAgo(3) },
    ] });
    throw new Error(`unexpected fetch ${u}`);
  };
  return { fetchImpl, sent };
}

function withEnv(fn) {
  return async () => {
    const saved = { t: process.env.INSTAGRAM_ACCESS_TOKEN, i: process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID };
    process.env.INSTAGRAM_ACCESS_TOKEN = "tok";
    process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = "ig1";
    try { await fn(); } finally {
      process.env.INSTAGRAM_ACCESS_TOKEN = saved.t;
      process.env.INSTAGRAM_BUSINESS_ACCOUNT_ID = saved.i;
    }
  };
}

test("dry run sends nothing and writes no ledger", withEnv(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igc-"));
  const ledgerPath = path.join(dir, "replied.json");
  const { fetchImpl, sent } = fakeGraph();
  const result = await run({ live: false, now: NOW, fetchImpl, ledgerPath, log: () => {} });
  assert.deepEqual(result, { comments: 2, targets: 1, sent: 0 });
  assert.equal(sent.length, 0);
  assert.equal(fs.existsSync(ledgerPath), false);
}));

test("live run replies once and records it, then skips it next time", withEnv(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igc-"));
  const ledgerPath = path.join(dir, "replied.json");
  const first = fakeGraph();
  assert.equal((await run({ live: true, now: NOW, fetchImpl: first.fetchImpl, ledgerPath, log: () => {} })).sent, 1);
  assert.deepEqual(first.sent[0].recipient, { comment_id: "c1" });
  const second = fakeGraph();
  assert.equal((await run({ live: true, now: NOW, fetchImpl: second.fetchImpl, ledgerPath, log: () => {} })).sent, 0);
  assert.equal(second.sent.length, 0);
}));

test("a per-comment refusal is recorded, an access error stops the run", withEnv(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "igc-"));
  const ledgerPath = path.join(dir, "replied.json");
  const refused = fakeGraph({ sendResult: { error: { code: 100, message: "already replied" } } });
  await run({ live: true, now: NOW, fetchImpl: refused.fetchImpl, ledgerPath, log: () => {} });
  assert.equal(JSON.parse(fs.readFileSync(ledgerPath, "utf8")).replied[0].status, "failed");

  const ledger2 = path.join(dir, "replied2.json");
  const denied = fakeGraph({ sendResult: { error: { code: 10, message: "permission" } } });
  await assert.rejects(run({ live: true, now: NOW, fetchImpl: denied.fetchImpl, ledgerPath: ledger2, log: () => {} }), /refused private replies/);
}));
