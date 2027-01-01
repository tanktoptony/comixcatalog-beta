import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { asOwner, newClient, seedUser, startDatabase, stopDatabase } from "./harness.js";

const outsider = "11111111-1111-4111-8111-111111111111";
const approved = "22222222-2222-4222-8222-222222222222";
const openUser = "33333333-3333-4333-8333-333333333333";

before(async () => { await startDatabase(); const db = newClient(); await db.connect(); const migration = await readFile(new URL("../../scripts/migrations/0133_marketplace_access_and_issue_desk.sql", import.meta.url), "utf8"); await db.query(migration); await seedUser(db, outsider); await seedUser(db, approved); await seedUser(db, openUser); await db.end(); });
after(async () => { await stopDatabase(); });

test("marketplace gate downgrades outsiders, allows approved and open mode, and preserves existing sale rows", async () => {
  const db = newClient(); await db.connect();
  await asOwner(db);
  const denied = await db.query("insert into public.user_collections(user_id,gcd_issue_id,status) values($1,1,'for_sale') returning status", [outsider]);
  assert.equal(denied.rows[0].status, "owned");
  assert.equal((await db.query("select count(*) from public.listings where seller_id=$1", [outsider])).rows[0].count, "0");

  await asOwner(db);
  await db.query("insert into public.marketplace_access(user_id) values($1)", [approved]);
  await asOwner(db);
  const allowed = await db.query("insert into public.user_collections(user_id,gcd_issue_id,status) values($1,2,'owned') returning id", [approved]);
  await db.query("update public.user_collections set status='for_sale' where id=$1", [allowed.rows[0].id]);
  assert.equal((await db.query("select count(*) from public.listings where collection_id=$1", [allowed.rows[0].id])).rows[0].count, "1");

  await asOwner(db);
  await db.query("update public.marketplace_settings set mode='open'");
  await asOwner(db);
  const openRow = await db.query("insert into public.user_collections(user_id,gcd_issue_id,status) values($1,3,'owned') returning id,status", [openUser]);
  await db.query("update public.user_collections set status='for_sale' where id=$1", [openRow.rows[0].id]);
  assert.equal((await db.query("select status from public.user_collections where id=$1", [openRow.rows[0].id])).rows[0].status, "for_sale");
  assert.equal((await db.query("select count(*) from public.listings where collection_id=$1", [openRow.rows[0].id])).rows[0].count, "1");

  await asOwner(db);
  const existing = await db.query("insert into public.user_collections(user_id,gcd_issue_id,status) values($1,4,'for_sale') returning id", [openUser]);
  const before = await db.query("select status from public.user_collections where id=$1", [existing.rows[0].id]);
  assert.equal(before.rows[0].status, "for_sale");
  await db.end();
});
