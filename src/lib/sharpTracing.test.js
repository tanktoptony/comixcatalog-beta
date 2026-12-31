// Every API route that loads sharp, directly or through photoEncode, must be
// listed with SHARP_BINARIES in next.config.mjs. Vercel's trace doesn't
// follow sharp's native libvips library, so a route left off crashes in
// production on every request ("libvips-cpp.so.8.18.6: cannot open shared
// object file") while working locally. /api/covers/photo was missed from
// Nov 30 to Dec 31, 2026.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "../..");
const API = path.join(ROOT, "src/app/api");
const LOADS_SHARP = /from\s+["']sharp["']|require\(["']sharp["']\)|import\(["']sharp["']\)|from\s+["'](?:@\/lib|\.{1,2}(?:\/\.\.)*\/(?:lib\/)?)?\/?photoEncode(?:\.js)?["']/;

function routeFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return routeFiles(full);
    return entry.name === "route.js" ? [full] : [];
  });
}

test("routes that load sharp ship its Linux binaries", () => {
  const config = fs.readFileSync(path.join(ROOT, "next.config.mjs"), "utf8");
  const listed = new Set([...config.matchAll(/"([^"]+)":\s*SHARP_BINARIES/g)].map((m) => m[1]));
  const needing = routeFiles(API)
    .filter((file) => LOADS_SHARP.test(fs.readFileSync(file, "utf8")))
    .map((file) => "/" + path.relative(path.join(ROOT, "src/app"), path.dirname(file)).split(path.sep).join("/"));
  assert.ok(needing.includes("/api/covers/photo"), "expected the photo route to be detected");
  assert.ok(needing.includes("/api/listings/photos/process"), "expected photoEncode users to be detected");
  const missing = needing.filter((route) => !listed.has(route));
  assert.deepEqual(missing, [], `add these to outputFileTracingIncludes with SHARP_BINARIES: ${missing.join(", ")}`);
});
