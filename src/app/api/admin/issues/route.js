import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/adminAuth";
import { ADMIN_ID } from "@/lib/admin";
import { getServiceClient } from "@/lib/supabase/service";

const PAGE = 1000;
const KINDS = new Set(["message", "catalog_request", "import_misses", "cover_scan"]);
const STATUSES = new Set(["open", "fixed", "no_action"]);

async function allRows(build) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await build().range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if ((data?.length ?? 0) < PAGE) return rows;
  }
}

async function safeRows(build) {
  try { return await allRows(build); } catch (error) { console.error("admin issue source", error); return []; }
}

function usernameMap(profiles) { return new Map(profiles.map((row) => [row.id, row.username])); }

export async function GET(req) {
  const auth = await requireAdmin(req);
  if (auth.response) return auth.response;
  const db = getServiceClient();
  const since = new Date(Date.now() - 60 * 86400000).toISOString();
  try {
    const [messages, requests, misses, scans, states] = await Promise.all([
      safeRows(() => db.from("messages").select("id,sender_id,recipient_id,body,created_at,is_system").eq("recipient_id", ADMIN_ID).eq("is_system", false).gte("created_at", since).order("created_at", { ascending: false })),
      safeRows(() => db.from("catalog_requests").select("id,user_id,title,issue_number,publisher,year,notes,source,search_term,status,resolved_note,created_at").gte("created_at", since).order("created_at", { ascending: false })),
      safeRows(() => db.from("import_misses").select("user_id,series,issue,year,outcome,created_at").gte("created_at", since).order("created_at", { ascending: true })),
      safeRows(() => db.from("cover_scans").select("id,user_id,created_at,extracted,outcome,chosen_gcd_issue_id").is("chosen_gcd_issue_id", null).in("outcome", ["not_in_catalog", "not_a_comic", "error", "capped"]).gte("created_at", since).order("created_at", { ascending: false })),
      safeRows(() => db.from("admin_issue_state").select("kind,ref,status,note,updated_at")),
    ]);
    const replies = await safeRows(() => db.from("messages").select("recipient_id,created_at").eq("sender_id", ADMIN_ID).gte("created_at", since));
    const repliedTo = new Map();
    for (const reply of replies) repliedTo.set(reply.recipient_id, [...(repliedTo.get(reply.recipient_id) ?? []), reply.created_at]);
    const ids = [...new Set([...messages.map((x) => x.sender_id), ...requests.map((x) => x.user_id), ...misses.map((x) => x.user_id), ...scans.map((x) => x.user_id)])];
    const { data: profiles, error } = ids.length ? await db.from("profiles").select("id,username").in("id", ids) : { data: [], error: null };
    if (error) throw error;
    const names = usernameMap(profiles ?? []);
    const stateMap = new Map(states.map((x) => [`${x.kind}:${x.ref}`, x]));
    const items = messages.map((x) => ({ kind: "message", ref: x.id, user_id: x.sender_id, username: names.get(x.sender_id), created_at: x.created_at, content: { body: x.body, replied: (repliedTo.get(x.sender_id) ?? []).some((when) => when > x.created_at) }, state: stateMap.get(`message:${x.id}`) ?? null }));
    const requestItems = requests.map((x) => ({ kind: "catalog_request", ref: x.id, user_id: x.user_id, username: names.get(x.user_id), created_at: x.created_at, content: x, state: stateMap.get(`catalog_request:${x.id}`) ?? (x.status && x.status !== "open" ? { status: "fixed", note: `Settled by the site: ${x.status}${x.resolved_note ? ` (${x.resolved_note})` : ""}` } : null) }));
    const grouped = new Map();
    for (const row of misses) {
      const day = row.created_at.slice(0, 10); const ref = `${row.user_id}:${day}`; const item = grouped.get(ref) ?? { kind: "import_misses", ref, user_id: row.user_id, username: names.get(row.user_id), created_at: row.created_at, content: { day, counts: {}, examples: [] }, state: stateMap.get(`import_misses:${ref}`) ?? null };
      item.content.counts[row.outcome] = (item.content.counts[row.outcome] ?? 0) + 1;
      if (item.content.examples.length < 10) item.content.examples.push({ series: row.series, issue: row.issue, year: row.year });
      grouped.set(ref, item);
    }
    const scanItems = scans.map((x) => ({ kind: "cover_scan", ref: x.id, user_id: x.user_id, username: names.get(x.user_id), created_at: x.created_at, content: { outcome: x.outcome, extracted: x.extracted }, state: stateMap.get(`cover_scan:${x.id}`) ?? null }));
    const all = [...items, ...requestItems, ...grouped.values(), ...scanItems].sort((a, b) => b.created_at.localeCompare(a.created_at));
    const counts = Object.fromEntries([...KINDS].map((kind) => [kind, all.filter((x) => x.kind === kind && (x.state?.status ?? "open") === "open").length]));
    const filter = new URL(req.url).searchParams.get("status") || "open";
    return NextResponse.json({ items: filter === "all" ? all : all.filter((x) => (x.state?.status ?? "open") === filter), counts });
  } catch (error) {
    console.error("admin issues", error);
    return NextResponse.json({ error: "Could not load the issue desk" }, { status: 500 });
  }
}

export async function POST(req) {
  const auth = await requireAdmin(req);
  if (auth.response) return auth.response;
  const body = await req.json().catch(() => null);
  if (!KINDS.has(body?.kind) || !body?.ref || !STATUSES.has(body?.status)) return NextResponse.json({ error: "Invalid issue state" }, { status: 400 });
  const { error } = await getServiceClient().from("admin_issue_state").upsert({ kind: body.kind, ref: String(body.ref), status: body.status, note: String(body.note ?? "").trim() || null, updated_at: new Date().toISOString() }, { onConflict: "kind,ref" });
  if (error) return NextResponse.json({ error: "Could not save issue state" }, { status: 500 });
  return NextResponse.json({ ok: true });
}
