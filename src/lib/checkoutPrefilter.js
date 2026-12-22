// Buy now on the marketplace list is decided per listing by the
// mkt_listing_checkout_block RPC (migration 0068), the one authority. Its
// first seller check refuses every listing whose seller has not finished
// Stripe setup or is restricted, and most sellers never set up Stripe. On
// 2026-12-22 the list rebuilt about 40 times an hour and called the RPC for
// all 436 priced listings each time (about 17,000 calls an hour, the most
// called query in the database) while only 106 belonged to the one ready
// seller.
//
// This skips only listings the RPC is certain to refuse: unpriced, or a
// seller with no account, charges or details missing, or a limited or
// suspended tier. Everything else (livemode, slab certs, photos, new-seller
// caps) is still the RPC's call. `accounts` null means the seller read
// failed, and then every priced listing goes to the RPC as before.
export function sellerReadyForCheckout(account) {
  if (!account) return false;
  if (!account.charges_enabled || !account.details_submitted) return false;
  return account.tier !== "limited" && account.tier !== "suspended";
}

export function checkoutCandidates(listings, accounts) {
  const priced = (listings ?? []).filter((listing) => listing?.price != null);
  if (accounts == null) return priced;
  const bySeller = new Map(accounts.map((account) => [account.user_id, account]));
  return priced.filter((listing) => sellerReadyForCheckout(bySeller.get(listing.sellerId)));
}
