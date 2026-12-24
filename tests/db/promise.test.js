import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { asOwner, asService, asUser, createOrder, newClient, seedListing, seedUser, startDatabase, stopDatabase } from "./harness.js";

// Seller Promise gate (migration 0129). Listings are dated explicitly:
// AFTER is past the grace cutoff, so the new photo and defect rules apply on
// any day these tests run; BEFORE is inside the grace window only until
// 2027-01-07 06:00 UTC, and those expectations follow the clock.
const AFTER = "2026-12-25T00:00:00Z";
const BEFORE = "2026-12-20T00:00:00Z";

before(() => startDatabase());
after(() => stopDatabase());

async function setup(options = {}) {
  const db = newClient(); await db.connect();
  const sellerId = randomUUID(), buyerId = randomUUID();
  await seedUser(db, sellerId); await seedUser(db, buyerId);
  const listing = await seedListing(db, { sellerId, ...options });
  await asOwner(db); await db.query("update public.listings set created_at=$2 where id=$1", [listing.listingId, options.createdAt ?? AFTER]);
  return { db, sellerId, buyerId, ...listing };
}
async function block(db, id) { await asService(db); return (await db.query("select public.mkt_listing_checkout_block($1) block", [id])).rows[0].block; }
async function gaps(db, id) { await asService(db); return (await db.query("select public.mkt_listing_photo_gaps($1) gaps", [id])).rows[0].gaps; }
async function photo(s, kind, moderation = "ok") {
  await asOwner(s.db);
  await s.db.query("insert into public.listing_photos(listing_id,collection_id,owner_id,storage_path,thumb_path,kind,moderation) values($1,$2,$3,$4,$4,$5,$6)", [s.listingId, s.collectionId, s.sellerId, `${kind}-${randomUUID()}`, kind, moderation]);
}
async function graceOpen(db) { await asOwner(db); return (await db.query("select now() < '2027-01-07T06:00:00Z'::timestamptz open")).rows[0].open; }

test("the current promise version is required, and order_create refuses without it", async () => {
  const s = await setup({ promise: false });
  assert.equal(await block(s.db, s.listingId), "needs_promise");
  await assert.rejects(() => createOrder(s.db, s.buyerId, s.listingId), { code: "55006", message: /needs_promise/ });
  await asOwner(s.db); await s.db.query("insert into public.seller_promises(user_id,version,text_sha256) values($1,'0',repeat('a',64))", [s.sellerId]);
  assert.equal(await block(s.db, s.listingId), "needs_promise", "an old version doesn't count");
  await asOwner(s.db); await s.db.query("insert into public.seller_promises(user_id,version,text_sha256) values($1,'1',repeat('b',64))", [s.sellerId]);
  assert.equal(await block(s.db, s.listingId), null);
  await s.db.end();
});

test("a raw book under $100 needs front, back, spine and interior", async () => {
  const s = await setup({ photos: false, priceCents: 2000 });
  assert.deepEqual(await gaps(s.db, s.listingId), ["front", "back", "spine", "interior"]);
  assert.equal(await block(s.db, s.listingId), "needs_photos");
  await photo(s, "front"); await photo(s, "back"); await photo(s, "interior");
  assert.deepEqual(await gaps(s.db, s.listingId), ["spine"]);
  await photo(s, "spine", "flagged");
  assert.deepEqual(await gaps(s.db, s.listingId), ["spine"], "a flagged photo doesn't count");
  await photo(s, "spine");
  assert.deepEqual(await gaps(s.db, s.listingId), []);
  assert.equal(await block(s.db, s.listingId), null);
  await s.db.end();
});

test("$100 and up adds two close-ups, and a defect photo counts as one", async () => {
  const s = await setup({ photos: false, priceCents: 15000, tier: "established" });
  for (const kind of ["front", "back", "spine", "interior"]) await photo(s, kind);
  assert.deepEqual(await gaps(s.db, s.listingId), ["closeup", "closeup"]);
  await photo(s, "defect");
  assert.deepEqual(await gaps(s.db, s.listingId), ["closeup"]);
  assert.equal(await block(s.db, s.listingId), "needs_photos");
  await photo(s, "closeup");
  assert.deepEqual(await gaps(s.db, s.listingId), []);
  assert.equal(await block(s.db, s.listingId), null);
  await s.db.end();
});

test("a slab needs front, back and label and skips the defect checklist", async () => {
  const s = await setup({ photos: false, slabCompany: "CGC", slabCertNumber: "123", defects: null, priceCents: 15000, tier: "established" });
  assert.deepEqual(await gaps(s.db, s.listingId), ["front", "back", "slab_label"]);
  await photo(s, "front"); await photo(s, "back");
  assert.equal(await block(s.db, s.listingId), "needs_photos");
  await photo(s, "slab_label");
  assert.equal(await block(s.db, s.listingId), null, "no spine, interior, close-ups or checklist for a slab");
  await s.db.end();
});

test("a raw book needs the defect checklist; an empty list means reviewed, no flaws", async () => {
  const s = await setup({ defects: null });
  assert.equal(await block(s.db, s.listingId), "needs_defect_check");
  await asOwner(s.db); await s.db.query("update public.listings set defects='{}' where id=$1", [s.listingId]);
  assert.equal(await block(s.db, s.listingId), null);
  await asOwner(s.db); await s.db.query("update public.listings set defects=array['creases','odor'] where id=$1", [s.listingId]);
  assert.equal(await block(s.db, s.listingId), null);
  await asOwner(s.db);
  await assert.rejects(() => s.db.query("update public.listings set defects=array['made_up'] where id=$1", [s.listingId]), { code: "23514" });
  await s.db.end();
});

test("books listed before the rule keep the old photo rule until January 7", async () => {
  const cheap = await setup({ photos: false, defects: null, priceCents: 2000, createdAt: BEFORE });
  const open = await graceOpen(cheap.db);
  assert.equal(await block(cheap.db, cheap.listingId), open ? null : "needs_photos");
  const pricey = await setup({ photos: false, defects: null, priceCents: 15000, tier: "established", createdAt: BEFORE });
  assert.equal(await block(pricey.db, pricey.listingId), "needs_photos");
  await photo(pricey, "front"); await photo(pricey, "back");
  assert.equal(await block(pricey.db, pricey.listingId), open ? null : "needs_photos", "front and back were enough before the rule");
  await cheap.db.end(); await pricey.db.end();
});

test("members read only their own promise rows and can't write any", async () => {
  const s = await setup();
  const other = randomUUID(); await seedUser(s.db, other);
  await asUser(s.db, s.sellerId);
  assert.equal((await s.db.query("select count(*)::int n from public.seller_promises")).rows[0].n, 1);
  await asUser(s.db, other);
  assert.equal((await s.db.query("select count(*)::int n from public.seller_promises")).rows[0].n, 0);
  await assert.rejects(() => s.db.query("insert into public.seller_promises(user_id,version,text_sha256) values($1,'1',repeat('c',64))", [other]), { code: "42501" });
  await assert.rejects(() => s.db.query("select public.mkt_listing_photo_gaps($1)", [s.listingId]), { code: "42501" });
  await asOwner(s.db); await s.db.end();
});
