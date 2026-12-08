import test from "node:test";
import assert from "node:assert/strict";
import {
  buildMemberLetter,
  claimCampaignSend,
  fillMemberLetter,
  parseMemberLetter,
  selectMemberLetterRecipients,
} from "./memberLetter.js";
import { REPLY_TO_EMAIL, resendBatch, withReplyTo } from "./newsletter.js";

const profile = (overrides = {}) => ({
  id: "member-id",
  username: "reader",
  is_founding_collector: false,
  email_tips: true,
  ...overrides,
});

test("founders and members audiences select the intended profiles", () => {
  const profiles = [
    profile({ id: "founder-id", username: "founder", is_founding_collector: true }),
    profile({ id: "member-id", username: "member" }),
    profile({ id: "off-id", username: "off", email_tips: false }),
    profile({ id: "null-id", username: "default-on", email_tips: null }),
    profile({ id: "test-id", username: "TEST_TONY" }),
    profile({ id: "test-two-id", username: "test_tony_depaul" }),
    profile({ id: "thrice-id", username: "thrice347" }),
    profile({ id: "tanktop-id", username: "tanktop__" }),
    profile({ id: "no-name-id", username: null }),
  ];

  assert.deepEqual(
    selectMemberLetterRecipients(profiles, { audience: "founders" }).map((row) => row.username),
    ["founder"]
  );
  assert.deepEqual(
    selectMemberLetterRecipients(profiles, { audience: "members" }).map((row) => row.username),
    ["founder", "member", "default-on"]
  );
});

test("only scopes to one username and sent campaign rows are skipped", () => {
  const profiles = [profile({ id: "one", username: "One" }), profile({ id: "two", username: "two" })];
  assert.deepEqual(
    selectMemberLetterRecipients(profiles, { audience: "members", only: "ONE" }).map((row) => row.id),
    ["one"]
  );
  assert.deepEqual(
    selectMemberLetterRecipients(profiles, { audience: "members", sentIds: new Set(["one"]) }).map((row) => row.id),
    ["two"]
  );
});

test("only can name Tony's own account for a test copy, but still honors email_tips", () => {
  const profiles = [
    profile({ id: "tank", username: "tanktop__" }),
    profile({ id: "test", username: "test_tony" }),
    profile({ id: "quiet", username: "quiet", email_tips: false, is_founding_collector: true }),
  ];
  assert.deepEqual(
    selectMemberLetterRecipients(profiles, { audience: "founders", only: "tanktop__" }).map((row) => row.id),
    ["tank"]
  );
  assert.deepEqual(selectMemberLetterRecipients(profiles, { audience: "founders", only: "quiet" }), []);
  assert.deepEqual(selectMemberLetterRecipients(profiles, { audience: "founders" }), []);
});

test("campaign claim lets one send through and blocks the second", async () => {
  const claimed = new Set();
  const db = {
    from() {
      return {
        upsert(row) {
          return {
            async select() {
              const key = `${row.user_id}:${row.campaign}`;
              if (claimed.has(key)) return { data: [], error: null };
              claimed.add(key);
              return { data: [{ user_id: row.user_id }], error: null };
            },
          };
        },
      };
    },
  };

  assert.equal(await claimCampaignSend(db, "user-1", "letter-2026-12"), true);
  assert.equal(await claimCampaignSend(db, "user-1", "letter-2026-12"), false);
});

test("member letter frontmatter is required and validated", () => {
  const valid = `---\nsubject: The plan through March\npreheader: A roadmap\naudience: founders\ncampaign: founders-roadmap-2026-12\n---\nHello, Founding Collectors.`;
  assert.deepEqual(parseMemberLetter(valid), {
    subject: "The plan through March",
    preheader: "A roadmap",
    body: "Hello, Founding Collectors.",
    audience: "founders",
    campaign: "founders-roadmap-2026-12",
  });
  assert.throws(() => parseMemberLetter(valid.replace("audience: founders", "audience: everyone")), /audience/);
  assert.throws(() => parseMemberLetter(valid.replace("preheader: A roadmap\n", "")), /preheader/);
  assert.throws(() => parseMemberLetter(valid.replace("campaign: founders-roadmap-2026-12", "campaign: Bad Campaign")), /campaign/);
});

test("the shared Resend payload always has the configured reply-to", () => {
  assert.equal(REPLY_TO_EMAIL, process.env.RESEND_REPLY_TO || "comixcatalog@gmail.com");
  assert.equal(withReplyTo({ to: "reader@example.com" }).reply_to, REPLY_TO_EMAIL);
  assert.equal(withReplyTo({ to: "reader@example.com", reply_to: "override@example.com" }).reply_to, "override@example.com");
});

test("the batch sender puts reply_to on the Resend request", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = process.env.RESEND_API_KEY;
  let request;
  process.env.RESEND_API_KEY = "test-resend-key";
  globalThis.fetch = async (_url, options) => {
    request = JSON.parse(options.body);
    return { ok: true, json: async () => ({ data: [{ id: "email-1" }] }) };
  };
  try {
    await resendBatch([{ to: "reader@example.com", subject: "Test", text: "Test" }]);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey == null) delete process.env.RESEND_API_KEY;
    else process.env.RESEND_API_KEY = originalKey;
  }
  assert.equal(request[0].reply_to, REPLY_TO_EMAIL);
});

test("{{invite_link}} becomes each recipient's own invite link", () => {
  const body = "Here's your link: {{invite_link}}\n\nOr tap Invite. {{invite_link}}";
  const filled = fillMemberLetter(body, { username: "Tanktop__" });
  assert.equal(filled.includes("{{invite_link}}"), false);
  assert.equal(filled.split("https://www.comixcatalog.com/join/tanktop__").length - 1, 2);
  assert.equal(fillMemberLetter("No link here.", { username: null }), "No link here.");
  assert.throws(() => fillMemberLetter(body, { username: null }), /no valid username/);
  assert.throws(() => fillMemberLetter(body, { username: "a b" }), /no valid username/);
});

test("a built letter carries the recipient's link, not the placeholder", () => {
  process.env.EMAIL_UNSUBSCRIBE_SECRET ??= "test-only-secret";
  const issue = { subject: "Bring one", preheader: "One collector", body: "Your link: {{invite_link}}", audience: "founders", campaign: "t" };
  const message = buildMemberLetter({ issue, email: "a@example.com", userId: "00000000-0000-0000-0000-000000000001", username: "collector_one" });
  for (const part of [message.text, message.html]) {
    assert.ok(part.includes("/join/collector_one"));
    assert.equal(part.includes("{{invite_link}}"), false);
  }
});
