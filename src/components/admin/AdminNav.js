"use client";

// One bar across every admin page, so each tool is one click from the others
// (Tony, 2027-01-01: "everything at my finger tips"). Shown to the admin
// account only; @test_tony can open /admin/private-members and sees no bar.

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { ADMIN_ID } from "@/lib/admin";
import { ADMIN_TOOLS, isActiveAdminLink } from "@/components/admin/adminTools";

export function AdminNavBar({ pathname }) {
  return (
    <nav className="admin-nav" aria-label="Admin">
      <div className="admin-nav-inner">
        <span className="admin-nav-brand">Admin</span>
        {ADMIN_TOOLS.filter((t) => t.nav).map(({ href, label, Icon }) => {
          const active = isActiveAdminLink(pathname, href);
          return (
            <Link key={href} href={href} className={`admin-nav-link${active ? " is-active" : ""}`} aria-current={active ? "page" : undefined}>
              <Icon size={15} strokeWidth={2} aria-hidden="true" />
              {label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

export default function AdminNav() {
  const { user } = useAuth();
  const pathname = usePathname() || "";
  if (user?.id !== ADMIN_ID) return null;
  return <AdminNavBar pathname={pathname} />;
}
