export function summarizeThreads(messages = [], viewerId) {
  const threads = new Map();
  const ordered = [...messages].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  for (const message of ordered) {
    const otherId = message.sender_id === viewerId ? message.recipient_id : message.sender_id;
    if (!threads.has(otherId)) threads.set(otherId, { otherId, lastMessage: message, unread: 0 });
    if (message.recipient_id === viewerId && message.read_at == null) threads.get(otherId).unread += 1;
  }
  return [...threads.values()];
}

export function messageDateLabel(iso, now = new Date()) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const day = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diff = Math.round((today - day) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// Slack groups a run of messages from one person under a single name and
// avatar until five minutes pass, the day changes, or a site note comes in.
export const MESSAGE_GROUP_GAP_MS = 5 * 60 * 1000;

export function shouldStartMessageGroup(current, previous, gapMs = MESSAGE_GROUP_GAP_MS) {
  if (!previous || current.sender_id !== previous.sender_id) return true;
  if (current.is_system || previous.is_system) return true;
  const now = new Date(current.created_at);
  const before = new Date(previous.created_at);
  if (now.toDateString() !== before.toDateString()) return true;
  return now - before > gapMs;
}

// The first message the viewer hadn't read when the thread loaded, for the
// "New" line. Null when everything was read.
export function firstUnreadId(messages = [], viewerId) {
  const first = messages.find((m) => m.recipient_id === viewerId && m.read_at == null && !m.__optimistic);
  return first ? first.id : null;
}

// "12:51 PM" beside a name, "12:51" in the gutter of a grouped line.
export function messageTime(iso, { short = false } = {}) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const text = date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return short ? text.replace(/\s?[AP]M$/i, "") : text;
}
