"use client";

import { useEffect, useMemo, useState } from "react";
import Badge from "@/components/Badge";
import { authedFetch } from "@/lib/apiClient";
import { useAuth } from "@/context/AuthContext";
import { BADGE_CATALOG, SECRET_BADGE_COUNT, badgeForDisplay } from "@/lib/badges/catalog";
import { isRare, rarityLabel, rarityPercent } from "@/lib/badges/rarity";
import { nextPatch, rarestPatch } from "@/lib/badges/spotlight";

// The badges page as a denim jacket: earned patches sewn on at their own
// slight angle, locked ones a chalk outline with gold thread stitched around
// as far as the member has got, the closest one (or, for visitors, the rarest)
// spotlit at the top. rarity: { total, counts } from loadBadgeRarity().
export default function BadgeGallery({ groups, profileId, username, showcase = [], foundingNumber, rarity = null }) {
  const { user } = useAuth();
  const isOwner = user?.id === profileId;
  const [selected, setSelected] = useState(showcase);
  const [message, setMessage] = useState("");
  const [ownerProgress, setOwnerProgress] = useState(null);
  useEffect(() => {
    if (!isOwner) return;
    authedFetch("/api/badges/sync", { method: "POST" }).then(async (response) => {
      const body = await response.json().catch(() => ({}));
      if (response.ok) setOwnerProgress(body);
    });
  }, [isOwner]);
  const displayGroups = useMemo(() => {
    if (!isOwner || !ownerProgress) return groups;
    const map = new Map();
    for (const badge of BADGE_CATALOG) {
      if (!map.has(badge.group)) map.set(badge.group, []);
      const earned = ownerProgress.earned.includes(badge.id);
      map.get(badge.group).push({ badge: badgeForDisplay(badge, { earned }), earned, progress: ownerProgress.progress[badge.id] });
    }
    return [...map.entries()];
  }, [groups, isOwner, ownerProgress]);
  const fresh = useMemo(() => new Set(ownerProgress?.new ?? []), [ownerProgress]);
  // The counts are cached for ten minutes, so a badge earned just now still
  // counts its holder.
  const rarityFor = (id, earned) => {
    if (!rarity?.total) return null;
    const count = Math.max(rarity.counts?.[id] ?? 0, earned ? 1 : 0);
    return { label: rarityLabel(count, rarity.total), rare: isRare(count, rarity.total) };
  };
  const earnedIds = displayGroups.flatMap(([, badges]) => badges.filter((entry) => entry.earned).map((entry) => entry.badge.id));
  const secretsFound = displayGroups.find(([name]) => name === "Secret")?.[1].filter((entry) => entry.earned).length ?? 0;
  const next = isOwner && ownerProgress ? nextPatch(BADGE_CATALOG.map((badge) => badgeForDisplay(badge, { earned: ownerProgress.earned.includes(badge.id) })), ownerProgress.progress) : null;
  const rarest = !next && rarity?.total ? rarestPatch(BADGE_CATALOG, earnedIds, rarity.counts) : null;
  const spotlight = next ?? rarest;
  async function toggle(id) {
    const nextPins = selected.includes(id) ? selected.filter((value) => value !== id) : [...selected, id].slice(-4);
    setSelected(nextPins);
    const response = await authedFetch("/api/badges/showcase", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ badges: nextPins }) });
    const body = await response.json().catch(() => ({}));
    setMessage(response.ok ? (nextPins.includes(id) ? "Pinned to your profile" : "Taken off your profile") : body.error ?? "Could not save your pins");
  }
  return (
    <div className="patch-jacket">
      <header className="patch-hero">
        {spotlight ? (
          <div className="patch-spotlight">
            <Badge badge={spotlight.badge} earned={!next} progress={next?.progress} foundingNumber={foundingNumber} size={170} showText={false} tilt={!next} />
            <div>
              <p className="patch-kicker">{next ? "Next patch" : "Rarest patch"}</p>
              <h2>{spotlight.badge.name}</h2>
              {next ? <>
                <p>{spotlight.badge.description}. <strong>{next.left.toLocaleString("en-US")} to go.</strong></p>
                <span className="patch-thread" role="img" aria-label={`${Math.round(next.ratio * 100)}% stitched`}><i style={{ width: `${Math.round(next.ratio * 100)}%` }} /></span>
              </> : <p>{spotlight.badge.description}. Only {Math.max(1, Math.round(rarityPercent(rarest.holders, rarity.total)))}% of collectors have one.</p>}
            </div>
          </div>
        ) : <div className="patch-spotlight"><div><p className="patch-kicker">{isOwner ? "Loading your patches" : "Fresh jacket"}</p><h2>{isOwner ? "Counting stitches..." : `@${username} hasn't sewn on a patch yet`}</h2></div></div>}
        <div className="patch-tally">
          <strong>{earnedIds.length}</strong>
          <span>{isOwner && ownerProgress ? `of ${BADGE_CATALOG.length} patches sewn on` : earnedIds.length === 1 ? "patch sewn on" : "patches sewn on"}</span>
          {isOwner && ownerProgress && <span className="patch-tally-bar" aria-hidden="true"><i style={{ width: `${Math.round((earnedIds.length / BADGE_CATALOG.length) * 100)}%` }} /></span>}
        </div>
      </header>
      {isOwner && <p className="badges-help">Tap Pin on up to four patches to show them on your profile.</p>}
      {message && <p className="badges-message" role="status">{message}</p>}
      {displayGroups.map(([name, badges]) => {
        const sewn = badges.filter((entry) => entry.earned).length;
        return (
          <section className={`patch-row${name === "Secret" ? " is-secret-row" : ""}`} key={name}>
            <h2 className="patch-label"><span>{name}</span>{isOwner && ownerProgress && <small>{sewn} of {badges.length}</small>}</h2>
            {name === "Secret" && <p className="badges-secret-count">{isOwner && ownerProgress ? `${secretsFound} of ${SECRET_BADGE_COUNT} found. Each one stays sealed until you earn it.` : `${secretsFound} of ${SECRET_BADGE_COUNT} secret patches found.`}</p>}
            <div className="badges-grid">
              {badges.map(({ badge, earned, progress }) => (
                <div key={badge.id} className="badge-choice">
                  <Badge badge={badge} earned={earned} progress={progress} foundingNumber={foundingNumber} rarity={rarityFor(badge.id, earned)} tilt fresh={fresh.has(badge.id)} />
                  {isOwner && earned && <button type="button" className={selected.includes(badge.id) ? "is-selected" : ""} aria-pressed={selected.includes(badge.id)} onClick={() => toggle(badge.id)}>{selected.includes(badge.id) ? "Pinned" : "Pin"}</button>}
                </div>
              ))}
            </div>
          </section>
        );
      })}
      {rarity?.total > 0 && <p className="patch-footnote">Percentages are the share of all {rarity.total.toLocaleString("en-US")} collectors on ComixCatalog who have earned that patch.</p>}
    </div>
  );
}
