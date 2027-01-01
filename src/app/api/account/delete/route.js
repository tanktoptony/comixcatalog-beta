// POST /api/account/delete — deletes the current user's account.
//
// Why server-side: removing an auth.users row requires the service_role key,
// which we can't expose to the browser. The flow:
//   1. Read the caller's access token, forwarded explicitly in the
//      Authorization header (see src/lib/supabase/server.js — there is no
//      session cookie to read it from).
//   2. Get their user.id (the only ID we need — they can only delete themselves).
//   3. Refuse deletion while marketplace orders, payouts, or disputes are open.
//   4. Service-role client deletes, in FK-safe order:
//        - user_collections (references comics.id and auth.users.id)
//        - comic_covers they uploaded, AND comic_covers on comics they
//          created (references comics.id and auth.users.id) — added
//          2026-09-13 after a live repro: a CSV-imported local `comics` row
//          left `auth.admin.deleteUser()` failing with an opaque "Database
//          error deleting user" (a naked FK violation), so the account
//          could never actually be deleted once a user had added so much as
//          one local/manual comic. See comics cleanup below.
//        - comics they created (created_by) — same FK reason
//        - the profile row
//        - finally, the auth.users row itself
//   5. Caller is signed out client-side after the response returns.
//
// The steps themselves live in src/lib/accountDeletionServer.js, shared with
// the admin member tools.
//
// Every database error stops the sequence before auth.users is removed. A
// partial cleanup is repairable; deleting the login while owned rows remain
// is not.

import { NextResponse } from "next/server";
import { getServiceClient } from "@/lib/supabase/service";
import { supabaseServer } from "@/lib/supabase/server";
import { deleteAccountAndData } from "@/lib/accountDeletionServer";



export async function POST(request) {
  let userId = null;
  try {
    // supabaseServer() has no cookie to read the caller's session from (see
    // its comment) — the client must forward its access token explicitly.
    const authHeader = request.headers.get("authorization") || "";
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();

    if (!token) {
      return NextResponse.json(
        { error: "Not authenticated." },
        { status: 401 }
      );
    }

    const supabase = supabaseServer(token);
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser(token);

    if (userError || !user) {
      return NextResponse.json(
        { error: "Not authenticated." },
        { status: 401 }
      );
    }
    userId = user.id;
  } catch (err) {
    console.error("delete-account: session read failed:", err);
    return NextResponse.json(
      { error: "Could not read session." },
      { status: 500 }
    );
  }

  const result = await deleteAccountAndData(getServiceClient(), userId);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true });
}
