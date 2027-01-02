import { readFile } from "node:fs/promises";
import { rm, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import net from "node:net";
import os from "node:os";
import { syncBuiltinESMExports } from "node:module";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";

const execFileAsync = promisify(execFile);

let postgres;
let databaseDir;
let port;

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const value = server.address().port;
      server.close(() => resolve(value));
    });
  });
}

export async function startDatabase() {
  // Some locked-down Windows runners make uv_os_get_passwd fail even though
  // initdb itself works. embedded-postgres only uses this value to detect root.
  try {
    os.userInfo();
  } catch {
    os.userInfo = () => ({ uid: -1, gid: -1, username: "postgres", homedir: tmpdir(), shell: null });
    syncBuiltinESMExports();
  }
  const { default: EmbeddedPostgres } = await import("embedded-postgres");
  databaseDir = await mkdtemp(join(tmpdir(), "cc-orders-"));
  port = await freePort();
  postgres = new EmbeddedPostgres({
    databaseDir, user: "postgres", password: randomBytes(16).toString("hex"), port, persistent: false,
    onLog: () => {}, onError: () => {}, initdbFlags: ["--encoding=UTF8", "--locale=C"],
  });
  await postgres.initialise();
  await postgres.start();
  await postgres.createDatabase("orders_test");
  const client = postgres.getPgClient("orders_test");
  await client.connect();
  const fixture = await readFile(new URL("./fixture.sql", import.meta.url), "utf8");
  const migration = await readFile(new URL("../../scripts/migrations/0066_marketplace_orders.sql", import.meta.url), "utf8");
  const sellersMigration = await readFile(new URL("../../scripts/migrations/0068_seller_accounts.sql", import.meta.url), "utf8");
  const payoutsMigration = await readFile(new URL("../../scripts/migrations/0070_stripe_events_payouts.sql", import.meta.url), "utf8");
  const threadsMigration = await readFile(new URL("../../scripts/migrations/0071_order_threads_emails.sql", import.meta.url), "utf8");
  const feedbackMigration = await readFile(new URL("../../scripts/migrations/0072_order_feedback.sql", import.meta.url), "utf8");
  const disputesMigration = await readFile(new URL("../../scripts/migrations/0073_disputes_refunds.sql", import.meta.url), "utf8");
  const fraudMigration = await readFile(new URL("../../scripts/migrations/0074_marketplace_fraud_limits.sql", import.meta.url), "utf8");
  const foundingMigration = await readFile(new URL("../../scripts/migrations/0076_founding_inbox_normalization.sql", import.meta.url), "utf8");
  const orderItemsMigration = await readFile(new URL("../../scripts/migrations/0085_order_items.sql", import.meta.url), "utf8");
  const modeSwitchMigration = await readFile(new URL("../../scripts/migrations/0090_seller_account_mode_switch.sql", import.meta.url), "utf8");
  const needsConditionMigration = await readFile(new URL("../../scripts/migrations/0093_checkout_needs_condition.sql", import.meta.url), "utf8");
  const needsShippingMigration = await readFile(new URL("../../scripts/migrations/0120_checkout_needs_shipping.sql", import.meta.url), "utf8");
  const moneySafetyMigration = await readFile(new URL("../../scripts/migrations/0124_marketplace_money_safety.sql", import.meta.url), "utf8");
  const reversalsReturnsMigration = await readFile(new URL("../../scripts/migrations/0128_marketplace_reversals_returns.sql", import.meta.url), "utf8");
  const sellerPromiseMigration = await readFile(new URL("../../scripts/migrations/0129_seller_promise.sql", import.meta.url), "utf8");
  const unshippedRefundMigration = await readFile(new URL("../../scripts/migrations/0130_unshipped_refund_claims.sql", import.meta.url), "utf8");
  const chargebackOpenReversalMigration = await readFile(new URL("../../scripts/migrations/0134_chargeback_open_reversal.sql", import.meta.url), "utf8");
  const newerSellerProtectionsMigration = await readFile(new URL("../../scripts/migrations/0135_newer_seller_protections.sql", import.meta.url), "utf8");
  const shipInsuranceSignatureMigration = await readFile(new URL("../../scripts/migrations/0136_ship_insurance_signature.sql", import.meta.url), "utf8");
  await client.query(fixture);
  await client.query(migration);
  await client.query(sellersMigration);
  await client.query(payoutsMigration);
  await client.query(threadsMigration);
  await client.query(feedbackMigration);
  await client.query(disputesMigration);
  await client.query(fraudMigration);
  await client.query(foundingMigration);
  await client.query(orderItemsMigration);
  await client.query(modeSwitchMigration);
  await client.query(needsConditionMigration);
  await client.query(needsShippingMigration);
  await client.query(moneySafetyMigration);
  await client.query(reversalsReturnsMigration);
  await client.query(sellerPromiseMigration);
  await client.query(unshippedRefundMigration);
  await client.query(chargebackOpenReversalMigration);
  await client.query(newerSellerProtectionsMigration);
  await client.query(shipInsuranceSignatureMigration);
  await client.end();
}

export function newClient() {
  return postgres.getPgClient("orders_test");
}

export async function stopDatabase() {
  try {
    if (postgres && process.platform === "win32" && postgres.process) {
      const pgCtl = join(process.cwd(), "node_modules", "@embedded-postgres", "windows-x64", "native", "bin", "pg_ctl.exe");
      await execFileAsync(pgCtl, ["-D", databaseDir, "stop", "-m", "immediate", "-w"]);
      postgres.process = undefined;
    } else if (postgres) {
      await postgres.stop();
    }
  } finally {
    if (databaseDir) {
      for (let attempt = 0; attempt < 10; attempt++) {
        try {
          await rm(databaseDir, { recursive: true, force: true });
          break;
        } catch (error) {
          if (attempt === 9) throw error;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
    }
  }
}

export async function asService(client) {
  await client.query("reset role");
  await client.query("set role service_role");
  await client.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role: "service_role" })]);
}

export async function asUser(client, uid) {
  await client.query("reset role");
  await client.query("set role authenticated");
  await client.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role: "authenticated", sub: uid })]);
}

export async function asOwner(client) {
  await client.query("reset role");
  await client.query("select set_config('request.jwt.claims', '', false)");
}

export async function seedUser(client, id, { visible = true, confirmed = true } = {}) {
  await asOwner(client);
  await client.query("insert into auth.users(id,email,email_confirmed_at) values($1,$2,$3)", [id, `${id}@test.invalid`, confirmed ? new Date() : null]);
  await client.query("insert into public.profiles(id,username,is_public,show_for_sale) values($1,$2,$3,$3)", [id, visible ? `u${id.replaceAll("-", "").slice(0, 8)}` : null, visible]);
}

export async function seedListing(client, { sellerId, priceCents = 5000, shippingCents = 0, issue = 1, onboarded = true, tier = "new", promise = true, photos = true, defects = "{}", slabCompany = null, slabCertNumber = null }) {
  await asOwner(client);
  if (onboarded) await client.query(`insert into public.seller_accounts(user_id,stripe_account_id,charges_enabled,payouts_enabled,details_submitted,tier)
    values($1,$2,true,true,true,$3) on conflict(user_id) do nothing`, [sellerId, `acct_${sellerId}`, tier]);
  const collection = await client.query(`insert into public.user_collections
    (user_id,gcd_issue_id,status,variant_label,copy_number,condition,grade_numeric)
    values($1,$2,'for_sale','Cover A',1,'NM',9.4) returning id`, [sellerId, issue]);
  const listing = await client.query(`insert into public.listings
    (seller_id,collection_id,gcd_issue_id,status,series_title,issue_number,release_year,publisher,variant_label,condition,grade_numeric,price_cents,shipping_cents,slab_company,slab_cert_number,defects)
    values($1,$2,$3::int,'active','Fixture Series',($3::int)::text,2026,'Fixture Publisher','Cover A','NM',9.4,$4,$5,$6,$7,$8) returning id`,
  [sellerId, collection.rows[0].id, issue, priceCents, shippingCents, slabCompany, slabCertNumber, defects]);
  if (promise) await client.query("insert into public.seller_promises(user_id,version,text_sha256) values($1,'1',repeat('a',64)) on conflict (user_id,version) do nothing", [sellerId]);
  if (photos) {
    const kinds = slabCompany ? ["front", "back", "slab_label"] : ["front", "back", "spine", "interior", ...(priceCents >= 10000 ? ["closeup", "closeup"] : [])];
    for (const kind of kinds) await client.query("insert into public.listing_photos(listing_id,collection_id,owner_id,storage_path,thumb_path,kind,moderation) values($1,$2,$3,$4,$4,$5,'ok')", [listing.rows[0].id, collection.rows[0].id, sellerId, `${kind}-${randomBytes(8).toString('hex')}`, kind]);
  }
  return { collectionId: collection.rows[0].id, listingId: listing.rows[0].id };
}

export async function createOrder(client, buyerId, listingId, requestId = "test") {
  await asService(client);
  return (await client.query("select * from public.order_create($1,$2,$3)", [buyerId, listingId, requestId])).rows[0];
}

export async function createMultiOrder(client, buyerId, listingIds, requestId = "test-multi") {
  await asService(client);
  return (await client.query("select * from public.order_create_multi($1,$2,$3)", [buyerId, listingIds, requestId])).rows[0];
}

export async function transition(client, orderId, to, actorId, role, payload = {}, requestId = null, eventId = null) {
  await asService(client);
  return (await client.query("select * from public.order_transition($1,$2,$3,$4,$5,$6,$7)", [orderId, to, actorId, role, payload, requestId, eventId])).rows[0];
}
