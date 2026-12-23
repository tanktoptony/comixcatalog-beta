import { createHash } from "node:crypto";
import { SELLER_PROMISE } from "./sellerPromise.js";

export function promiseTextSha256() {
  return createHash("sha256").update(JSON.stringify(SELLER_PROMISE)).digest("hex");
}
