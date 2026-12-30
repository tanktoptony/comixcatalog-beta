// Pure helpers for taking covers off the site (migration 0131) and putting
// them back. scripts/hideCovers.js does the database and storage work.

export const PUBLIC_BUCKET = "canonical-covers";
export const THUMB_BUCKET = "cover-thumbs";
export const PRIVATE_BUCKET = "hidden-covers";

export function thumbPath(storagePath) {
  return storagePath ? `w400/${storagePath}.webp` : null;
}

// Where the hidden files are kept in the private bucket.
export function privatePaths(storagePath) {
  if (!storagePath) return null;
  return { original: `original/${storagePath}`, thumb: `thumb/${storagePath}.webp` };
}

// The hidden_covers row for a canonical cover or a variant image.
export function hiddenRecord(kind, row, { reason = "nudity", hiddenBy = null } = {}) {
  if (kind !== "cover" && kind !== "variant") throw new Error(`unknown kind ${kind}`);
  if (!row?.id) throw new Error("row without id");
  return {
    kind,
    row_id: row.id,
    gcd_issue_id: row.gcd_issue_id == null ? null : Number(row.gcd_issue_id),
    series_gcd_id: kind === "cover" && row.series_gcd_id != null ? Number(row.series_gcd_id) : null,
    issue_number: kind === "cover" ? row.issue_number ?? null : null,
    source: row.source ?? null,
    external_issue_id: kind === "cover" ? row.external_issue_id ?? null : null,
    source_image_id: kind === "variant" ? (row.source_image_id == null ? null : String(row.source_image_id)) : null,
    storage_path: row.storage_path ?? null,
    reason,
    row_data: row,
    hidden_by: hiddenBy,
  };
}

// Listings whose snapshot cover is this file (cover_path may be the bare path
// or a full public URL).
export function listingUsesPath(coverPath, storagePath) {
  if (!coverPath || !storagePath) return false;
  return coverPath === storagePath || coverPath.endsWith(`/${storagePath}`);
}

// Library card cache keys to drop so cached cards stop pointing at the file.
export function cacheKeysFor(gcdIssueIds) {
  return [...new Set((gcdIssueIds ?? []).filter((id) => Number.isInteger(Number(id)) && Number(id) > 0).map((id) => `gcd-${Number(id)}`))];
}

// Parse a sweep results file into the ids to hide. Only verdict "nudity" is
// hidden; "implied" and "suggestive" are listed for a person to decide.
export function idsToHide(results, verdicts = ["nudity"]) {
  const want = new Set(verdicts);
  const covers = [];
  const variants = [];
  for (const r of results ?? []) {
    if (!r || !want.has(r.verdict)) continue;
    if (r.kind === "variant") variants.push(r.id);
    else if (r.kind === "cover") covers.push(r.id);
  }
  return { covers: [...new Set(covers)], variants: [...new Set(variants)] };
}
