import { markSvg } from "@/lib/badges/marks";

function Shape({ shape, uid }) {
  if (shape === "diamond") return <><polygon points="64,3 125,64 64,125 3,64" fill="#0b1e5b" /><polygon points="64,12 116,64 64,116 12,64" fill={`url(#${uid}-night)`} /><polygon points="64,7.5 120.5,64 64,120.5 7.5,64" fill="none" stroke="#f6cf2e" strokeWidth="2.5" strokeDasharray="4 3" /></>;
  if (shape === "circle") return <><circle cx="64" cy="64" r="60" fill="#0b1e5b" /><circle cx="64" cy="64" r="54" fill={`url(#${uid}-twill)`} /><circle cx="64" cy="64" r="57" fill="none" stroke="#f6cf2e" strokeWidth="2.5" strokeDasharray="4 3" /></>;
  if (shape === "hex") return <><polygon points="64,4 116,34 116,94 64,124 12,94 12,34" fill="#0b1e5b" /><polygon points="64,11 110,38 110,90 64,117 18,90 18,38" fill={`url(#${uid}-gold)`} /><polygon points="64,7.5 113,36 113,92 64,120.5 15,92 15,36" fill="none" stroke="#0b1e5b" strokeWidth="2.5" strokeDasharray="4 3" /></>;
  return <><path d="M64 4 116 20v42c0 34-26 54-52 62-26-8-52-28-52-62V20Z" fill="#0b1e5b" /><path d="M64 11 110 25v37c0 30-23 48-46 55-23-7-46-25-46-55V25Z" fill={`url(#${uid}-twill)`} /><path d="M64 7.5 113 22.5V62c0 32-25 51-49 58.5C40 113 15 94 15 62V22.5Z" fill="none" stroke="#f6cf2e" strokeWidth="2.5" strokeDasharray="4 3" /></>;
}

// The edge a locked patch is stitched along, one path per shape, starting at
// the top so the thread runs clockwise from twelve o'clock.
const EDGE = {
  diamond: "M64 4 124 64 64 124 4 64Z",
  circle: "M64 4a60 60 0 1 1 0 120a60 60 0 1 1 0-120",
  hex: "M64 4 116 34v60l-52 30-52-30V34Z",
  shield: "M64 4 116 20v42c0 34-26 54-52 62-26-8-52-28-52-62V20Z",
};

function Mark({ badge, foundingNumber }) {
  // Static SVG markup from the shared mark artwork (src/lib/badges/marks.js).
  return <g dangerouslySetInnerHTML={{ __html: markSvg(badge, { foundingNumber, fontFamily: "var(--font-display), Impact, sans-serif" }) }} />;
}

// A patch sewn on by hand never sits perfectly straight: -3 to 3 degrees,
// fixed per badge so it doesn't jump between visits.
export function badgeTilt(id = "") {
  let hash = 0;
  for (const character of String(id)) hash = (hash * 31 + character.charCodeAt(0)) | 0;
  return ((Math.abs(hash) % 61) - 30) / 10;
}

// rarity: { label, rare } from src/lib/badges/rarity.js, shown under the text.
// tilt: sew the earned patch on at its own slight angle (badge gallery).
// fresh: just earned, so it gets stitched on when the page opens.
export default function Badge({ badge, earned = true, progress, foundingNumber, size = 128, showText = true, showName = false, rarity = null, tilt = false, fresh = false }) {
  const percent = progress?.target ? Math.min(100, Math.round((progress.progress / progress.target) * 100)) : 0;
  const hiddenSecret = badge.secret && !earned;
  const locked = !earned && !hiddenSecret;
  const uid = `badge-${badge.id}`;
  const edge = EDGE[badge.shape] ?? EDGE.shield;
  const left = Math.max(0, (progress?.target ?? badge.threshold ?? 1) - (progress?.progress ?? 0));
  const classes = ["collector-badge", hiddenSecret ? "is-secret" : locked ? "is-locked" : "is-earned", fresh ? "is-fresh" : ""].filter(Boolean).join(" ");
  return (
    <div className={classes} style={{ "--badge-size": `${size}px`, "--tilt": tilt && earned ? `${badgeTilt(badge.id)}deg` : "0deg" }}>
      <div className="collector-badge-patch">
        <svg viewBox="0 0 128 128" role="img" aria-label={`${badge.name}${earned ? "" : locked ? `, locked, ${percent}% stitched` : ", locked"}`}>
          <defs>
            <pattern id={`${uid}-twill`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><rect width="6" height="6" fill="#123c9c" /><rect width="3" height="6" fill="#1a49b4" /></pattern>
            <pattern id={`${uid}-night`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><rect width="6" height="6" fill="#2a1760" /><rect width="3" height="6" fill="#36207a" /></pattern>
            <pattern id={`${uid}-gold`} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(35)"><rect width="6" height="6" fill="#f2c425" /><rect width="3" height="6" fill="#f7d54e" /></pattern>
            {locked && <mask id={`${uid}-sewn`} maskUnits="userSpaceOnUse" x="0" y="0" width="128" height="128"><path d={edge} pathLength="100" fill="none" stroke="#fff" strokeWidth="12" strokeDasharray={`${percent} 100`} /></mask>}
          </defs>
          <g className="collector-badge-body">
            <Shape shape={badge.shape} uid={uid} />
            <Mark badge={badge} foundingNumber={foundingNumber ?? badge.foundingNumber} />
          </g>
          {/* Locked: a chalk outline where the patch will go, and gold thread
              stitched around it as far as the member has got. */}
          {(locked || hiddenSecret) && <path className="collector-badge-chalk" d={edge} fill="none" stroke="#fbf6e6" strokeOpacity=".42" strokeWidth="2" strokeDasharray="1.5 4.5" strokeLinecap="round" />}
          {locked && percent > 0 && <path className="collector-badge-thread" d={edge} fill="none" stroke="#f6cf2e" strokeWidth="3.2" strokeDasharray="5 3.5" strokeLinecap="round" mask={`url(#${uid}-sewn)`} />}
          {fresh && <path className="collector-badge-sewing" d={edge} pathLength="100" fill="none" stroke="#fbf6e6" strokeWidth="3" strokeLinecap="round" />}
        </svg>
      </div>
      {showName && !showText && <span className="collector-badge-name">{badge.name}</span>}
      {showText && <>
        <strong>{badge.name}</strong>
        <small>{badge.description}</small>
        {locked && <span className="badge-togo">{percent > 0 ? `${left.toLocaleString("en-US")} to go` : "Not started"}</span>}
      </>}
      {showText && rarity?.label && <span className={`badge-rarity${rarity.rare ? " is-rare" : ""}`}>{rarity.rare && <b>Rare</b>}{rarity.label}</span>}
    </div>
  );
}
