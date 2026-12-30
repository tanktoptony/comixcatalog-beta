import test from "node:test";
import assert from "node:assert/strict";
import { parseVerdict, summarize, costDollars, thumbUrl, originalUrl, SWEEP_SCHEMA, VERDICTS } from "./coverNuditySweep.js";

const reply = (text, stop = "end_turn") => ({ stop_reason: stop, content: [{ type: "thinking", thinking: "" }, { type: "text", text }] });

test("parseVerdict reads the structured answer", () => {
  assert.deepEqual(parseVerdict(reply('{"verdict":"nudity","reason":"bare breasts"}')), { verdict: "nudity", reason: "bare breasts" });
  assert.equal(parseVerdict(reply('{"verdict":"none","reason":"costumed hero"}')).verdict, "none");
});

test("refusals and junk go to a person, never hidden or passed", () => {
  assert.deepEqual(parseVerdict({ stop_reason: "refusal", stop_details: { category: "general_harms" }, content: [] }), { verdict: "review", reason: "refused (general_harms)" });
  assert.equal(parseVerdict(reply("not json")).verdict, "review");
  assert.equal(parseVerdict(reply('{"verdict":"maybe","reason":"x"}')).verdict, "review");
  assert.equal(parseVerdict(reply("", "max_tokens")).reason, "unreadable answer (max_tokens)");
  assert.equal(parseVerdict(null).verdict, "review");
});

test("summarize counts every verdict", () => {
  const s = summarize([{ verdict: "nudity" }, { verdict: "none" }, { verdict: "none" }, { verdict: "review" }, { verdict: "error" }]);
  assert.equal(s.nudity, 1);
  assert.equal(s.none, 2);
  assert.equal(s.review, 1);
  assert.equal(s.error, 1);
  assert.equal(s.implied, 0);
});

test("cost uses Opus 5.5 prices", () => {
  assert.equal(costDollars({ input_tokens: 1_000_000, output_tokens: 0 }), 4);
  assert.equal(costDollars({ input_tokens: 0, output_tokens: 1_000_000 }), 20);
});

test("urls and schema", () => {
  assert.equal(thumbUrl("https://x", "a/b.jpg"), "https://x/storage/v1/object/public/cover-thumbs/w400/a/b.jpg.webp");
  assert.equal(originalUrl("https://x", "a/b.jpg"), "https://x/storage/v1/object/public/canonical-covers/a/b.jpg");
  assert.deepEqual(SWEEP_SCHEMA.properties.verdict.enum, VERDICTS);
  assert.equal(SWEEP_SCHEMA.additionalProperties, false);
});
