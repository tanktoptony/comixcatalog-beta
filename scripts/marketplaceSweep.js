import "dotenv/config";
import { createClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import { runMarketplaceSweep } from "./lib/marketplaceSweep.js";
import { notifyAdmin } from "../src/lib/marketplaceNotify.js";
import { runSalesSweep } from "../src/lib/sellerSalesServer.js";
import { runStuckPaymentAlerts } from "./lib/marketplaceAlerts.js";

const apply = process.argv.includes("--apply");
const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
const stripeKey = process.env.STRIPE_MKT_SECRET_KEY;

if (!url || !key || !stripeKey) {
  throw new Error("NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY and STRIPE_MKT_SECRET_KEY are required");
}

const db = createClient(url, key, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const stripe = new Stripe(stripeKey);

const summary = await runMarketplaceSweep({ db, stripe, notifyAdmin, apply });
if (summary.errors) process.exitCode = 1;

// Seller sales (migration 0126): end the ones that are over, start the ones
// that are due, announce the new ones. Until 0126 is applied the function is
// missing and this step says so instead of failing the run.
try {
  const sales = await runSalesSweep(db, { apply });
  console.log(`Seller sales: ${JSON.stringify(sales)}`);
} catch (error) {
  if (["PGRST202", "42883", "42P01", "PGRST205"].includes(error?.code)) console.log("Seller sales: skipped, migration 0126 not applied yet.");
  else {
    console.error(`Seller sales sweep failed: ${error.message}`);
    process.exitCode = 1;
  }
}

// Stuck payments: email Tony about money that should have moved and didn't
// (scripts/lib/marketplaceAlerts.js). A failure here never fails the sweep.
try {
  await runStuckPaymentAlerts({ db, notifyAdmin, apply });
} catch (error) {
  console.error(`Stuck payment alerts failed: ${error.message}`);
}
