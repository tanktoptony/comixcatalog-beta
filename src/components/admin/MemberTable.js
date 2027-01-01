"use client";

// Rows of members for the admin dashboard and /admin/members: who they are,
// where they came from, whether their login works, and what they have.

import Link from "next/link";

export function shortDate(value) {
  return value ? new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "";
}

export default function MemberTable({ members }) {
  return (
    <div className="admin-table-wrap">
      <table className="admin-table admin-member-table">
        <thead>
          <tr><th>Member</th><th>Joined</th><th>Login</th><th>Books</th><th>Came from</th><th>Has</th><th /></tr>
        </thead>
        <tbody>
          {members.map((m) => (
            <tr key={m.id}>
              <td><Link href={`/admin/members/${encodeURIComponent(m.username)}`}>@{m.username}</Link>{!m.is_public && <span className="admin-tag">private</span>}</td>
              <td>{shortDate(m.created_at)}</td>
              <td><span className={`admin-state admin-state-${m.state.tone}`}>{m.state.label}</span></td>
              <td>{m.owned_count ?? ""}</td>
              <td>{[m.signup_source, m.signup_campaign].filter(Boolean).join(" · ") || "unknown"}</td>
              <td className="admin-has">
                {m.is_founding_collector && <span className="admin-pill founding">Founder</span>}
                {m.is_pro && <span className="admin-pill on">Pro</span>}
                {m.is_patron && <span className="admin-pill on">Patron</span>}
                {m.marketplace_allowed && <span className="admin-pill on">Marketplace</span>}
              </td>
              <td><Link className="admin-btn admin-btn-small" href={`/admin/members/${encodeURIComponent(m.username)}`}>Manage</Link></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
