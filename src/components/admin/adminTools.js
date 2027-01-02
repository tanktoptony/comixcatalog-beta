// Every admin tool, in one list: the admin bar and the dashboard's tool grid
// both read it, so a new admin page shows up in both places.

import { BarChart3, ClipboardCheck, Flag, Gauge, Inbox, LockKeyhole, Package, Store, Users, Video } from "lucide-react";

export const ADMIN_TOOLS = [
  { href: "/admin", label: "Dashboard", Icon: Gauge, nav: true },
  { href: "/admin/members", label: "Members", Icon: Users, nav: true, blurb: "Look up anyone, fix accounts, welcome new members" },
  { href: "/admin/issues", label: "Issue desk", Icon: Inbox, nav: true, blurb: "Messages, book requests, import misses, failed scans" },
  { href: "/admin/issues#marketplace", label: "Marketplace", Icon: Store, nav: false, blurb: "Who can buy and sell, and the open or approved switch" },
  { href: "/admin/review", label: "Review queue", Icon: ClipboardCheck, nav: true, blurb: "Book requests waiting for a catalog match" },
  { href: "/admin/reports", label: "Reports", Icon: Flag, nav: true, blurb: "Reported listings, messages and members" },
  { href: "/admin/orders", label: "Orders", Icon: Package, nav: true, blurb: "Marketplace orders, refunds and disputes" },
  { href: "/admin/traction", label: "Traction", Icon: BarChart3, nav: true, blurb: "Signups, sources and activity over time" },
  { href: "/admin/private-members", label: "Private members", Icon: LockKeyhole, nav: true, blurb: "Members with private profiles and their books" },
  { href: "/admin/production-assets", label: "Site assets", Icon: Video, nav: true, blurb: "Video and image assets for production" },
];

export function isActiveAdminLink(pathname, href) {
  if (href === "/admin") return pathname === "/admin";
  return pathname === href || pathname.startsWith(`${href}/`);
}
