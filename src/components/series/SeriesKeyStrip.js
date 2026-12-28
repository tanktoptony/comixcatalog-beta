"use client";

/* eslint-disable @next/next/no-img-element */

import Link from "next/link";
import { KeyRound } from "lucide-react";
import { coverThumb } from "@/lib/coverThumb";
import { issueNumberText } from "@/lib/issueNumberLabel";

const STRIP_MAX = 30;

// One scrolling row of key issues, in issue order, in place of the old
// timeline that filled about three screens before the first issue showed.
// The full list (and the timeline) stays on /series/<id>/keys.
export default function SeriesKeyStrip({ seriesId, keys, collectionIds }) {
  const list = Array.isArray(keys) ? keys : [];
  if (!list.length) return null;
  const shown = list.slice(0, STRIP_MAX);
  const majors = list.filter((k) => Number(k.tier) === 1).length;
  return (
    <section className="series-keys" aria-labelledby="series-keys-title">
      <div className="series-keys-head">
        <h2 id="series-keys-title">Key issues</h2>
        <span>{list.length} key{list.length === 1 ? "" : "s"}{majors ? `, ${majors} major` : ""}</span>
        <Link href={`/series/${seriesId}/keys`}>See all{list.length > shown.length ? ` ${list.length}` : ""} with the timeline</Link>
      </div>
      <ol className="series-keys-row">
        {shown.map((key) => {
          const id = `gcd-${key.gcd_issue_id}`;
          const owned = collectionIds?.has(id);
          const major = Number(key.tier) === 1;
          return (
            <li key={key.gcd_issue_id}>
              <Link prefetch={false} href={`/issue/${id}`} className={`series-key-tile${major ? " is-major" : ""}`} title={key.reason || undefined}>
                <span className="series-key-cover">
                  {key.cover
                    ? <img src={coverThumb(key.cover)} alt="" loading="lazy" width={112} height={168} />
                    : <span className="series-key-nocover">{issueNumberText(key.issue_number) || "One-shot"}</span>}
                  {owned && <span className="run-owned-check" aria-label="You own this">✓</span>}
                  {major && <span className="series-key-major"><KeyRound size={11} strokeWidth={2.6} aria-hidden="true" />KEY</span>}
                </span>
                <strong>{issueNumberText(key.issue_number) || "One-shot"}</strong>
                <small>{key.reason}</small>
              </Link>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
