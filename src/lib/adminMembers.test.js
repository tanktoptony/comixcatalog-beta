import test from "node:test";
import assert from "node:assert/strict";
import { actionAllowedOn, escapeLike, isSuspended, memberSummary, parseMemberAction, providersOf, signInState } from "./adminMembers.js";

const NOW = Date.parse("2027-01-01T12:00:00Z");

test("escapeLike escapes wildcards", () => {
  assert.equal(escapeLike("a_b%c\\"), "a\\_b\\%c\\\\");
});

test("suspension reads banned_until", () => {
  assert.equal(isSuspended({ banned_until: "2127-01-01T00:00:00Z" }, NOW), true);
  assert.equal(isSuspended({ banned_until: "2026-01-01T00:00:00Z" }, NOW), false);
  assert.equal(isSuspended({ banned_until: null }, NOW), false);
  assert.equal(isSuspended(null, NOW), false);
});

test("sign-in state names the first problem", () => {
  assert.equal(signInState(null, NOW).label, "No login found");
  assert.equal(signInState({ banned_until: "2127-01-01T00:00:00Z", email_confirmed_at: "x", last_sign_in_at: "x" }, NOW).label, "Suspended");
  assert.equal(signInState({ email_confirmed_at: null }, NOW).label, "Email not confirmed");
  assert.equal(signInState({ email_confirmed_at: "x", last_sign_in_at: null }, NOW).label, "Never signed in");
  assert.equal(signInState({ email_confirmed_at: "x", last_sign_in_at: "x" }, NOW).tone, "ok");
});

test("providers come from app_metadata", () => {
  assert.deepEqual(providersOf({ app_metadata: { providers: ["email", "google", "google"] } }), ["email", "google"]);
  assert.deepEqual(providersOf({ app_metadata: { provider: "email" } }), ["email"]);
  assert.deepEqual(providersOf(null), []);
});

test("member summary combines profile, login and extras", () => {
  const row = memberSummary(
    { id: "u1", username: "annie", created_at: "2026-12-01", is_public: false, is_founding_collector: true, signup_source: "instagram" },
    { email: "a@example.com", email_confirmed_at: "2026-12-01", last_sign_in_at: "2026-12-31", app_metadata: { provider: "email" } },
    { marketplaceAllowed: true, ownedCount: 12 },
    NOW,
  );
  assert.equal(row.is_public, false);
  assert.equal(row.is_founding_collector, true);
  assert.equal(row.marketplace_allowed, true);
  assert.equal(row.owned_count, 12);
  assert.equal(row.state.label, "Active");
  assert.deepEqual(row.providers, ["email"]);
});

test("actions are validated", () => {
  assert.deepEqual(parseMemberAction({ action: "pro", value: true }, "annie"), { action: "pro", value: true });
  assert.ok(parseMemberAction({ action: "pro", value: "yes" }, "annie").error);
  assert.ok(parseMemberAction({ action: "nuke" }, "annie").error);
  assert.deepEqual(parseMemberAction({ action: "founding" }, "annie"), { action: "founding", value: true });
  assert.ok(parseMemberAction({ action: "delete", confirm: "anni" }, "annie").error);
  assert.deepEqual(parseMemberAction({ action: "delete", confirm: " Annie " }, "annie"), { action: "delete", value: true });
});

test("the admin account can't suspend or delete itself", () => {
  assert.equal(actionAllowedOn("delete", "admin", "admin"), false);
  assert.equal(actionAllowedOn("suspend", "admin", "admin"), false);
  assert.equal(actionAllowedOn("pro", "admin", "admin"), true);
  assert.equal(actionAllowedOn("delete", "someone", "admin"), true);
});
