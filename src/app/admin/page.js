"use client";

// The admin dashboard: the founders push, what needs Tony today, new members
// to welcome, a member search and every tool. Reached from "Admin" in the
// avatar menu (admin account only). Server routes are the authority; this
// page only hides itself from everyone else. The look lives in DashboardView.

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { ADMIN_ID } from "@/lib/admin";
import { authedFetch } from "@/lib/apiClient";
import DashboardView from "@/components/admin/DashboardView";

async function getJson(path) {
  const res = await authedFetch(path);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Could not load ${path}`);
  return json;
}

export default function AdminDashboard() {
  const { user, loading } = useAuth();
  const router = useRouter();
  const [overview, setOverview] = useState(null);
  const [openIssues, setOpenIssues] = useState(null);
  const [recent, setRecent] = useState(null);
  const [sync, setSync] = useState(null);
  const [error, setError] = useState("");
  const isAdmin = !loading && user?.id === ADMIN_ID;

  useEffect(() => {
    if (!loading && user?.id !== ADMIN_ID) router.replace("/");
  }, [loading, user, router]);

  useEffect(() => {
    if (!isAdmin) return;
    getJson("/api/admin/overview").then(setOverview).catch((e) => setError(e.message));
    getJson("/api/admin/issues?status=open").then((d) => setOpenIssues(Object.values(d.counts ?? {}).reduce((a, b) => a + (b || 0), 0))).catch(() => setOpenIssues(null));
    getJson("/api/admin/members?days=7").then((d) => setRecent(d.members ?? [])).catch((e) => setError(e.message));
    getJson("/api/admin/listing-sync").then(setSync).catch(() => setSync(null));
  }, [isAdmin]);

  if (!isAdmin) return <main className="admin-shell"><p>Loading…</p></main>;

  return <DashboardView overview={overview} openIssues={openIssues} recent={recent} sync={sync} error={error} onSearch={(q) => router.push(`/admin/members?q=${encodeURIComponent(q)}`)} />;
}
