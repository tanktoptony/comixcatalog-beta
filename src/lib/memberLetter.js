import { signTipsUnsubscribeToken } from "./activationNudges.js";
import { buildInviteUrl } from "./invites.js";
import { parseNewsletter, renderNewsletter, SITE_URL, wrapNewsletter } from "./newsletter.js";
import { TEST_ACCOUNT_USERNAMES } from "./traction.js";

export const MEMBER_LETTER_EXCLUDED_USERNAMES = new Set([
  ...TEST_ACCOUNT_USERNAMES,
  "thrice347",
  "tanktop__",
]);

function normalizedNames(only) {
  if (only instanceof Set) return new Set([...only].map((name) => String(name).trim().toLowerCase()).filter(Boolean));
  if (Array.isArray(only)) return new Set(only.map((name) => String(name).trim().toLowerCase()).filter(Boolean));
  return new Set(String(only || "").split(",").map((name) => name.trim().toLowerCase()).filter(Boolean));
}

export function validateMemberLetter(issue) {
  if (!issue?.subject) throw new Error('frontmatter needs "subject"');
  if (typeof issue.preheader !== "string") throw new Error('frontmatter needs "preheader"');
  if (!issue.audience || !["founders", "members"].includes(issue.audience)) {
    throw new Error('frontmatter "audience" must be "founders" or "members"');
  }
  if (!/^[a-z0-9-]{3,64}$/.test(String(issue.campaign || ""))) {
    throw new Error('frontmatter "campaign" must be 3-64 lowercase letters, digits or dashes');
  }
  return issue;
}

export function parseMemberLetter(markdown) {
  const frontmatter = markdown.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!frontmatter) throw new Error("missing frontmatter block");
  const meta = {};
  for (const line of frontmatter[1].split(/\r?\n/)) {
    const i = line.indexOf(":");
    if (i > 0) meta[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  const issue = parseNewsletter(markdown);
  if (!Object.hasOwn(meta, "preheader")) throw new Error('frontmatter needs "preheader"');
  return validateMemberLetter({ ...issue, audience: meta.audience, campaign: meta.campaign });
}

export function selectMemberLetterRecipients(profiles, { audience, only = "", sentIds = new Set(), excluded = MEMBER_LETTER_EXCLUDED_USERNAMES } = {}) {
  const onlyNames = normalizedNames(only);
  const sent = new Set([...sentIds].map(String));
  return profiles.filter((profile) => {
    const username = String(profile.username || "").trim().toLowerCase();
    if (!username || profile.email_tips === false) return false;
    if (sent.has(String(profile.id))) return false;
    // --only names an exact member, usually Tony's own account for a test copy,
    // so it skips the test-account exclusion and the audience check.
    if (onlyNames.size) return onlyNames.has(username);
    if (excluded.has(username)) return false;
    return audience === "founders" ? profile.is_founding_collector === true : audience === "members";
  });
}

export async function claimCampaignSend(db, userId, campaign) {
  const { data, error } = await db.from("email_campaign_sends")
    .upsert({ user_id: userId, campaign }, { onConflict: "user_id,campaign", ignoreDuplicates: true })
    .select("user_id");
  if (error) throw new Error(`Claim failed for ${userId}: ${error.message}`);
  return (data ?? []).length > 0;
}

export async function releaseCampaignSend(db, userId, campaign) {
  const { error } = await db.from("email_campaign_sends").delete().eq("user_id", userId).eq("campaign", campaign);
  if (error) console.error(`Could not release the claim for ${userId}: ${error.message}`);
}

export function memberLetterUnsubscribeUrl(userId) {
  const token = signTipsUnsubscribeToken(userId);
  return `${SITE_URL}/unsubscribe/tips?token=${encodeURIComponent(token)}`;
}

// {{invite_link}} in a letter becomes the recipient's own invite link
// (/join/<username>), so a "bring one collector" letter hands each founder
// the link that credits them. A recipient without a valid username fails the
// build: better no email than one with a raw placeholder in it.
export const INVITE_LINK_PLACEHOLDER = "{{invite_link}}";

export function fillMemberLetter(body, { username = null } = {}) {
  if (!body.includes(INVITE_LINK_PLACEHOLDER)) return body;
  const url = buildInviteUrl(username);
  if (!url) throw new Error("this letter uses {{invite_link}} but the recipient has no valid username");
  return body.split(INVITE_LINK_PLACEHOLDER).join(url);
}

export function buildMemberLetter({ issue, email, userId, username = null }) {
  const rendered = renderNewsletter(fillMemberLetter(issue.body, { username }));
  const unsubscribeUrl = memberLetterUnsubscribeUrl(userId);
  const wrapped = wrapNewsletter({ ...issue, ...rendered }, unsubscribeUrl);
  return {
    to: email,
    subject: issue.subject,
    html: wrapped.html,
    text: wrapped.text,
    headers: {
      "List-Unsubscribe": `<${unsubscribeUrl}>`,
      "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
    },
  };
}
