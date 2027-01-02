"use client";

// Member cards for the admin dashboard and /admin/members: who they are,
// where they came from, whether their login works, and what they have. A
// grid of rows on desktop that stacks into cards on a phone.

import Link from "next/link";
import { ChevronRight } from "lucide-react";

export function shortDate(value) {
  return value ? new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
}

export function MemberAvatar({ username, size = "md" }) {
  const letter = String(username || "?").replace(/[^a-z0-9]/gi, "").charAt(0).toUpperCase() || "?";
  return <span className={`admin-avatar admin-avatar-${size}`} aria-hidden="true">{letter}</span>;
}

export default function MemberTable({ members }) {
  return (
    <ul className="admin-members">
      {members.map((m) => {
        const href = `/admin/members/${encodeURIComponent(m.username)}`;
        const source = [m.signup_source, m.signup_campaign].filter(Boolean).join(" · ");
        return (
          <li key={m.id}>
            <Link href={href} className="admin-member">
              <MemberAvatar username={m.username} />
              <span className="admin-member-main">
                <span className="admin-member-name">@{m.username}{!m.is_public && <span className="admin-tag">private</span>}</span>
                <span className="admin-member-meta">Joined {shortDate(m.created_at)}{source ? ` · ${source}` : ""}</span>
              </span>
              <span className="admin-member-books"><strong>{m.owned_count ?? "?"}</strong> {m.owned_count === 1 ? "book" : "books"}</span>
              <span className="admin-member-flags">
                <span className={`admin-state admin-state-${m.state.tone}`}>{m.state.label}</span>
                {m.is_founding_collector && <span className="admin-pill founding">Founder</span>}
                {m.is_pro && <span className="admin-pill on">Pro</span>}
                {m.is_patron && <span className="admin-pill on">Patron</span>}
                {m.marketplace_allowed && <span className="admin-pill on">Marketplace</span>}
              </span>
              <ChevronRight className="admin-member-go" size={18} aria-hidden="true" />
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
