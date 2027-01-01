"use client";

// One bar across every admin page, so each tool is one click from the others
// (Tony, 2027-01-01: "everything at my finger tips"). Shown to the admin
// account only; @test_tony can open /admin/private-members and sees no bar.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { ADMIN_ID } from "@/lib/admin";

export const ADMIN_LINKS = [
  { href: "/admin", label: "Dashboard" },
  { href: "/admin/members", label: "Members" },
  { href: "/admin/issues", label: "Issue desk" },
  { href: "/admin/review", label: "Review queue" },
  { href: "/admin/reports", label: "Reports" },
  { href: "/admin/orders", label: "Orders" },
  { href: "/admin/traction", label: "Traction" },
  { href: "/admin/private-members", label: "Private members" },
  { href: "/admin/production-assets", label: "Site assets" },
];

export function isActiveAdminLink(pathname, href) {
  if (href === "/admin") return pathname === "/admin";
  return pathname === href || pathname.startsWith(`${href}/`);
}

export default function AdminNav() {
  const { user } = useAuth();
  const pathname = usePathname() || "";
  if (user?.id !== ADMIN_ID) return null;
  return (
    <nav className="admin-nav" aria-label="Admin">
      <div className="admin-nav-inner">
        {ADMIN_LINKS.map((link) => (
          <Link key={link.href} href={link.href} className={`admin-nav-link${isActiveAdminLink(pathname, link.href) ? " is-active" : ""}`} aria-current={isActiveAdminLink(pathname, link.href) ? "page" : undefined}>
            {link.label}
          </Link>
        ))}
      </div>
    </nav>
  );
}
