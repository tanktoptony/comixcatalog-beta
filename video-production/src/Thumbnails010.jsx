// YouTube thumbnails for Episode 010, "Witchblade: The Comic That Outlived the
// Bad Girl Era". ComixCatalog Originals family (same as Batman 007): cream
// page, two or three contrasting panels, gold headline box, navy corner bar.
// Art = the three #1 covers the script puts side by side (section 10):
// Witchblade #1 (Nov 1995, Turner), Witchblade #1 (Dec 2017, cover A) and
// Witchblade #1 (Jul 2024, Silvestri cover). No character names: the 2017 and
// 2024 covers aren't confirmed as a specific bearer, so year tags only.
// Tony 12-02: v1 didn't say what the video is about. Every headline now leads
// with WITCHBLADE in the biggest type, and the lead pairs the two covers that
// show the gauntlet (1995, 2024). Second lines are Tony's script lines or
// facts from it ("Thirty years ... later", "Where should I start?").
// 1995 crops stay on face, gauntlet and logo; the headline box covers the
// armor below the face so the thumbnail is YouTube-safe.

import React from "react";
import { Caption, CornerBar, Panel, Paper, art, useComicFonts } from "../shared/components/comicPage.jsx";

const EP = "episode-010";
const A = {
  wb1995: ["art/covers/wb1995-1.jpg", 979, 1519],
  wb2017: ["art/covers/wb2017-1a.jpg", 892, 1404],
  wb2024: ["art/covers/wb2024-1.jpg", 1246, 1944],
};
const img = (k) => art(EP, A[k]);
const bar = { title: "Witchblade · 1995 to now", sub: "ComixCatalog Originals" };
const BIG = (text, size = 128) => ({ text, size });

// A (lead): 1995 against 2024, both with the gauntlet in frame.
export function Thumb010ThenNow() {
  useComicFonts();
  return <Paper>
    <Panel points={[[16, 16], [668, 16], [612, 704], [16, 704]]} image={img("wb1995")} focus={[0.33, 0.33]} zoom={1.25} />
    <Panel points={[[682, 16], [1264, 16], [1264, 704], [626, 704]]} image={img("wb2024")} focus={[0.5, 0.27]} zoom={1.2} />
    <Caption lines={["1995"]} size={70} note rotate={-3} pos={{ left: 40, top: 130 }} />
    <Caption lines={["2024"]} size={70} note rotate={3} pos={{ right: 40, top: 150 }} />
    <Caption lines={["Comic · TV · Anime"]} size={44} note rotate={2} pos={{ left: 560, bottom: 262 }} />
    <Caption lines={[BIG("Witchblade"), { text: "30 years later", size: 78 }]} rotate={-2} pos={{ left: 240, bottom: 36 }} />
    <CornerBar {...bar} pos={{ left: 30, top: 30 }} />
  </Paper>;
}

// B: Tony's own hook (cold open / section 02), the 1995 cover dominant.
export function Thumb010NeverBought() {
  useComicFonts();
  return <Paper>
    <Panel points={[[16, 16], [860, 16], [800, 704], [16, 704]]} image={img("wb1995")} focus={[0.36, 0.366]} zoom={1.25} />
    <Panel points={[[874, 16], [1264, 16], [1264, 704], [814, 704]]} image={img("wb2024")} focus={[0.5, 0.3]} zoom={1.3} />
    <Caption lines={["2024"]} size={64} note rotate={3} pos={{ right: 40, top: 150 }} />
    <Caption lines={[{ text: "I never bought", size: 84 }, BIG("Witchblade")]} rotate={-2} pos={{ left: 250, bottom: 36 }} />
    <CornerBar {...bar} pos={{ left: 30, top: 30 }} />
  </Paper>;
}

// C: all three #1s, with the question Tony ends the episode on.
export function Thumb010WhereStart() {
  useComicFonts();
  return <Paper>
    <Panel points={[[16, 16], [440, 16], [420, 704], [16, 704]]} image={img("wb1995")} focus={[0.387, 0.355]} zoom={2} />
    <Panel points={[[454, 16], [852, 16], [842, 704], [434, 704]]} image={img("wb2017")} focus={[0.62, 0.36]} zoom={1.3} />
    <Panel points={[[866, 16], [1264, 16], [1264, 704], [856, 704]]} image={img("wb2024")} focus={[0.5, 0.25]} zoom={1.45} />
    <Caption lines={["1995"]} size={58} note rotate={-3} pos={{ left: 40, top: 130 }} />
    <Caption lines={["2017"]} size={58} note rotate={2} pos={{ left: 560, top: 130 }} />
    <Caption lines={["2024"]} size={58} note rotate={3} pos={{ right: 40, top: 150 }} />
    <Caption lines={[BIG("Witchblade", 120), { text: "Where should I start?", size: 66 }]} rotate={-2} pos={{ left: 150, bottom: 36 }} />
    <CornerBar {...bar} pos={{ left: 30, top: 30 }} />
  </Paper>;
}

export const THUMBNAILS_010 = [
  ["Thumb010ThenNow", Thumb010ThenNow], ["Thumb010NeverBought", Thumb010NeverBought], ["Thumb010WhereStart", Thumb010WhereStart],
];
