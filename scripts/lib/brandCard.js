// Renders a branded 1080x1350 (4:5) Instagram card server-side via satori
// (JSX -> SVG) + resvg (SVG -> PNG). Used for the "brand" post family in
// instagramBot.js (feature highlights, catalog stats) and for blog-post
// spotlights in crossPostBlog.js, as opposed to the cover-photo posts which
// just repost an existing canonical_covers image.
//
// Style matches the approved feature carousels and the site's share images
// (Tony, 2026-12-07: the old navy square clashed with the rest of the feed):
// near-black background, gold kicker in spaced capitals, Big Shoulders
// headline in white with its last phrase in gold, Inter body, and the
// COMIXCATALOG / Catalog. Collect. Connect. footer. Colors come from
// src/lib/og/theme.js. An optional image (a blog banner) runs across the top.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import satori from "satori";
import { Resvg } from "@resvg/resvg-js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ASSETS = path.resolve(__dirname, "../assets");
const OG_FONTS = path.resolve(__dirname, "../../src/assets/og-fonts");

const COLORS = {
  bg: "#0b0a09",
  text: "#f4f1ea",
  muted: "#b9b2a5",
  gold: "#e3b341",
  red: "#e0483e",
  line: "#2c2925",
};

let fontsCache = null;
function loadFonts() {
  if (fontsCache) return fontsCache;
  fontsCache = [
    { name: "Inter", data: fs.readFileSync(path.join(ASSETS, "inter-400.woff")), weight: 400, style: "normal" },
    { name: "Inter", data: fs.readFileSync(path.join(ASSETS, "inter-700.woff")), weight: 700, style: "normal" },
    { name: "Big Shoulders", data: fs.readFileSync(path.join(OG_FONTS, "BigShoulders-800.ttf")), weight: 800, style: "normal" },
  ];
  return fontsCache;
}

export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;
const PAD = 72;
const IMAGE_HEIGHT = 608; // 16:9 across the full width

// Splits a headline so its last phrase can be set in gold, the way the
// carousels end on a gold line: after the last comma, colon or question
// mark when what follows is a real phrase, else the last two words.
export function splitHeadline(headline) {
  const text = String(headline || "").trim();
  const m = text.match(/^(.*[,:?.!])\s+(\S.*)$/);
  if (m && m[2].split(/\s+/).length >= 2 && m[1].length >= 4) return [m[1], m[2]];
  const words = text.split(/\s+/);
  if (words.length < 4) return [text, ""];
  return [words.slice(0, -2).join(" "), words.slice(-2).join(" ")];
}

function headlineSize(headline, hasImage) {
  const n = headline.length;
  if (hasImage) return n > 48 ? 84 : n > 28 ? 100 : 120;
  return n > 48 ? 104 : n > 28 ? 128 : 150;
}

function el(type, style, children) {
  return { type, props: { style: { display: "flex", ...style }, children } };
}

// kicker: short label ("New on the blog"). headline: the big line. subtext:
// one or two supporting sentences. accent: "gold" | "red" for the kicker.
// imageDataUri: optional banner shown full width across the top.
function cardTree({ kicker, headline, subtext, accent = "gold", imageDataUri }) {
  const accentColor = accent === "red" ? COLORS.red : COLORS.gold;
  const hasImage = Boolean(imageDataUri);
  const [lead, tail] = splitHeadline(headline);
  const size = headlineSize(headline, hasImage);

  const top = hasImage
    ? el("div", { position: "relative", width: CARD_WIDTH, height: IMAGE_HEIGHT, flexShrink: 0 }, [
        {
          type: "img",
          props: { src: imageDataUri, width: CARD_WIDTH, height: IMAGE_HEIGHT, style: { objectFit: "cover", width: CARD_WIDTH, height: IMAGE_HEIGHT } },
        },
        el("div", {
          position: "absolute",
          left: 0,
          right: 0,
          bottom: 0,
          height: 220,
          backgroundImage: `linear-gradient(to bottom, rgba(11,10,9,0), ${COLORS.bg})`,
        }),
      ])
    : null;

  const body = el(
    "div",
    { flexDirection: "column", flexGrow: 1, justifyContent: hasImage ? "flex-start" : "center", padding: `${hasImage ? 8 : 0}px ${PAD}px 0`, gap: 26 },
    [
      el("div", { color: accentColor, fontFamily: "Inter", fontSize: 30, fontWeight: 700, letterSpacing: 5, textTransform: "uppercase" }, kicker),
      el(
        "div",
        { flexDirection: "column", fontFamily: "Big Shoulders", fontWeight: 800, fontSize: size, lineHeight: 0.92, textTransform: "uppercase", letterSpacing: 0.5 },
        [el("div", { color: COLORS.text }, lead), tail ? el("div", { color: COLORS.gold }, tail) : null].filter(Boolean),
      ),
      subtext ? el("div", { color: COLORS.muted, fontFamily: "Inter", fontSize: 34, fontWeight: 400, lineHeight: 1.4, maxWidth: 920 }, subtext) : null,
    ].filter(Boolean),
  );

  const footer = el(
    "div",
    { margin: `0 ${PAD}px`, padding: "30px 0 56px", borderTop: `2px solid ${COLORS.line}`, alignItems: "center", justifyContent: "space-between" },
    [
      el("div", { color: COLORS.text, fontFamily: "Big Shoulders", fontWeight: 800, fontSize: 46, letterSpacing: 1.5 }, "COMIXCATALOG"),
      el("div", { color: COLORS.muted, fontFamily: "Inter", fontSize: 26, fontWeight: 400 }, "Catalog. Collect. Connect."),
    ],
  );

  return el(
    "div",
    {
      width: CARD_WIDTH,
      height: CARD_HEIGHT,
      flexDirection: "column",
      backgroundColor: COLORS.bg,
      ...(hasImage ? {} : { backgroundImage: "radial-gradient(circle at 50% 0%, rgba(227,179,65,0.16), rgba(11,10,9,0) 60%)" }),
      paddingTop: hasImage ? 0 : PAD,
    },
    [top, body, footer].filter(Boolean),
  );
}

// Fetches an image and returns it as a data URI for satori, or null.
export async function imageDataUri(url) {
  if (!url) return null;
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const type = res.headers.get("content-type") || "image/jpeg";
    if (!/^image\/(jpeg|png)/.test(type)) return null;
    return `data:${type};base64,${Buffer.from(await res.arrayBuffer()).toString("base64")}`;
  } catch {
    return null;
  }
}

export async function renderBrandCard({ kicker, headline, subtext, accent, imageDataUri: image }) {
  const svg = await satori(cardTree({ kicker, headline, subtext, accent, imageDataUri: image }), {
    width: CARD_WIDTH,
    height: CARD_HEIGHT,
    fonts: loadFonts(),
  });
  const resvg = new Resvg(svg, { fitTo: { mode: "width", value: CARD_WIDTH } });
  return resvg.render().asPng();
}
