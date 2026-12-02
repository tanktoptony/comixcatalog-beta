import React from "react";
import { AbsoluteFill, Composition, Sequence } from "remotion";
import { EPISODES, assetFolder } from "../episodes.js";
import { normalizeTimeline } from "../shared/timeline.js";
import { EpisodeRenderer } from "../shared/EpisodeRenderer.jsx";
import { VIDEO, CHANNEL_INTRO } from "../shared/brand.js";
import { ThumbShelf, ThumbNotHere, ThumbFace } from "./Thumbnails.jsx";
import { THUMBNAILS_002 } from "./Thumbnails002.jsx";
import { THUMBNAILS_003 } from "./Thumbnails003.jsx";
import { THUMBNAILS_004 } from "./Thumbnails004.jsx";
import { THUMBNAILS_005 } from "./Thumbnails005.jsx";
import { THUMBNAILS_006 } from "./Thumbnails006.jsx";
import { THUMBNAILS_007 } from "./Thumbnails007.jsx";
import { THUMBNAILS_008 } from "./Thumbnails008.jsx";
import { THUMBNAILS_009 } from "./Thumbnails009.jsx";
import { THUMBNAILS_010 } from "./Thumbnails010.jsx";
import { ShortClip } from "./Shorts.jsx";
import { ChannelBanner, ChannelBannerComic } from "./Banner.jsx";
import { ChannelIntro, ChannelSting } from "./ChannelIntro.jsx";
import { FoundersStory } from "./FoundersStory.jsx";
import { PageFlipSting } from "../shared/components/pageFlipSting.jsx";
import { STING_PAGES as STING_PAGES_008 } from "../episode-008/sting.js";

import { SHORTS, END_CARD, shortRange } from "../shorts.js";
import { narrationWords as narrationWords001 } from "../episode-001/timeline.v3.js";
import { narrationWords as narrationWords002 } from "../episode-002/timeline.js";
import { narrationWords as narrationWords003 } from "../episode-003/timeline.js";
import { narrationWords as narrationWords004 } from "../episode-004/timeline.js";
import { shortsWords as shortsWords005 } from "../episode-005/shorts-timeline.js";
import { fixWords as fixWords005 } from "../episode-005/fixWords.js";
import { shortsWords as shortsWords006 } from "../episode-006/shorts-timeline.js";
import { shortsCaptionWords as shortsWords007 } from "../episode-007/shorts-timeline.js";
import { shortsWords as shortsWords008 } from "../episode-008/shorts-timeline.js";
import { shortsWords as shortsWords009 } from "../episode-009/shorts-timeline.js";
import { Dossier001Reveal, Dossier001Cosmic, Dossier001Front, Dossier001Back, Dossier001FrontFrame, Dossier001FrontArt, Dossier001FrontLettering, Dossier001BackFrame, Dossier001BackMeters, Dossier001BackLettering } from "./Dossier006.jsx";
import { PackOpen, RetroCard } from "../shared/components/packOpen.jsx";
import { EpisodeContext, SegmentContext } from "../shared/components/primitives.jsx";

const previewCards = [
  { asset: "art/cards90/doom-1990.jpg", size: [685, 954] },
  { asset: "art/cards90/doom-1991.jpg", size: [245, 350] },
  { asset: "art/cards90/doom-1992.jpg", size: [252, 350] },
  { asset: "art/cards90/doom-1993.jpg", size: [640, 897] },
];

function PackPreview006() {
  return <EpisodeContext.Provider value={{ episodeId: "episode-006" }}><AbsoluteFill>
    <Sequence durationInFrames={135}><SegmentContext.Provider value={{ durationInFrames: 135 }}><PackOpen card="art/cards90/doom-1990.jpg" cardSize={[685, 954]} packArt="art/marvel-doom-hero.jpg" packArtSize={[2000, 667]} lines={["SUPER-VILLAIN", "TRADING CARDS", "SERIES I · 1990"]} /></SegmentContext.Provider></Sequence>
    <Sequence from={135} durationInFrames={75}><SegmentContext.Provider value={{ durationInFrames: 75 }}><RetroCard cards={previewCards} /></SegmentContext.Provider></Sequence>
  </AbsoluteFill></EpisodeContext.Provider>;
}

const shortDetails = {
  "episode-001-v3": {
    words: narrationWords001,
    endCardTitle: "Where to Start Reading X-Men",
  },
  "episode-002": {
    words: narrationWords002,
    endCardTitle: "Jonathan Hickman's Comics You Might Have Missed",
  },
  "episode-003": {
    words: narrationWords003,
    endCardTitle: "Two Long Boxes and the Birth of ComixCatalog",
  },
  "episode-004": {
    words: narrationWords004,
    endCardTitle: "Coheed and Cambria: The Story Behind The Amory Wars",
  },
  "episode-005-shorts": {
    words: fixWords005(shortsWords005),
    endCardTitle: "The Amory Wars, Part 2: The Second Stage Turbine Blade",
  },
  "episode-006-shorts": {
    words: shortsWords006,
    endCardTitle: "The Power Index · Power Profile #001: Doctor Doom",
  },
  "episode-007-shorts": {
    words: shortsWords007,
    endCardTitle: "Every Generation Has Its Own Batman",
  },
  "episode-008-shorts": {
    words: shortsWords008,
    endCardTitle: "The Nice House on the Lake",
  },
  "episode-009-shorts": {
    words: shortsWords009,
    endCardTitle: "The Amory Wars Part 3",
  },
};

// YouTube thumbnails (scripts/thumbs.mjs).
export const THUMBNAILS = [
  ["Thumb001Shelf", ThumbShelf],
  ["Thumb001NotHere", ThumbNotHere],
  ["Thumb001Face", ThumbFace],
  ...THUMBNAILS_002,
  ...THUMBNAILS_003,
  ...THUMBNAILS_004,
  ...THUMBNAILS_005,
  ...THUMBNAILS_006,
  ...THUMBNAILS_007,
  ...THUMBNAILS_008,
  ...THUMBNAILS_009,
  ...THUMBNAILS_010,
];

export function Root() {
  return (
    <>
      {EPISODES.map((ep) => {
        const timeline = normalizeTimeline(ep, VIDEO.fps);
        return (
          <Composition
            key={ep.compositionId}
            id={ep.compositionId}
            component={EpisodeRenderer}
            durationInFrames={timeline.durationInFrames}
            fps={VIDEO.fps}
            width={VIDEO.width}
            height={VIDEO.height}
            defaultProps={{ episodeId: assetFolder(ep), timeline }}
          />
        );
      })}
      {SHORTS.map((s) => {
        const ep = EPISODES.find((e) => e.id === s.episode);
        if (!ep) throw new Error(`${s.id}: episode not found: ${s.episode}`);
        const details = shortDetails[ep.id];
        if (!details) throw new Error(`${s.id}: short details not found for ${ep.id}`);
        const timeline = normalizeTimeline(ep, VIDEO.fps);
        const { from, to } = shortRange(ep, s);
        return (
          <Composition
            key={s.id}
            id={s.id}
            component={ShortClip}
            durationInFrames={Math.round((to - from + END_CARD) * VIDEO.fps)}
            fps={VIDEO.fps}
            width={1080}
            height={1920}
            defaultProps={{ episodeId: assetFolder(ep), timeline, from, to, hook: s.hook, words: details.words, endCardTitle: details.endCardTitle }}
          />
        );
      })}
      <Composition id="ChannelIntro" component={ChannelIntro} durationInFrames={CHANNEL_INTRO.frames} fps={VIDEO.fps} width={VIDEO.width} height={VIDEO.height} />
      <Composition id="ChannelSting" component={ChannelSting} durationInFrames={Math.round(2.5 * VIDEO.fps)} fps={VIDEO.fps} width={VIDEO.width} height={VIDEO.height} />
      <Composition id="StingPageFlip" component={PageFlipSting} defaultProps={{ pages: STING_PAGES_008, sound: "episode-008/audio/STING_PAGEFLIP.wav" }} durationInFrames={Math.round(6 * VIDEO.fps)} fps={VIDEO.fps} width={VIDEO.width} height={VIDEO.height} />
      <Composition id="FoundersStory" component={FoundersStory} durationInFrames={1} fps={30} width={1080} height={1920} defaultProps={{ left: 71 }} />
      <Composition id="ChannelBanner" component={ChannelBanner} durationInFrames={1} fps={30} width={2560} height={1440} />
      <Composition id="ChannelBannerComic" component={ChannelBannerComic} durationInFrames={1} fps={30} width={2560} height={1440} />
      {THUMBNAILS.map(([id, component, size = { width: 1280, height: 720 }]) => (
        <Composition key={id} id={id} component={component} durationInFrames={1} fps={30} width={size.width} height={size.height} />
      ))}
      <Composition id="Dossier001Reveal" component={Dossier001Reveal} durationInFrames={150} fps={30} width={1920} height={1080} />
      <Composition id="PackPreview006" component={PackPreview006} durationInFrames={210} fps={30} width={1920} height={1080} />
      <Composition id="Dossier001Cosmic" component={Dossier001Cosmic} durationInFrames={120} fps={30} width={1920} height={1080} defaultProps={{ overlay: "cosmic" }} />
      <Composition id="Dossier001Beyonder" component={Dossier001Cosmic} durationInFrames={120} fps={30} width={1920} height={1080} defaultProps={{ overlay: "beyonder" }} />
      <Composition id="Dossier001GodEmperor" component={Dossier001Cosmic} durationInFrames={120} fps={30} width={1920} height={1080} defaultProps={{ overlay: "godEmperor" }} />
      {[["Dossier001Front", Dossier001Front], ["Dossier001Back", Dossier001Back], ["Dossier001FrontFrame", Dossier001FrontFrame], ["Dossier001FrontArt", Dossier001FrontArt], ["Dossier001FrontLettering", Dossier001FrontLettering], ["Dossier001BackFrame", Dossier001BackFrame], ["Dossier001BackMeters", Dossier001BackMeters], ["Dossier001BackLettering", Dossier001BackLettering]].map(([id, component]) => <Composition key={id} id={id} component={component} durationInFrames={1} fps={30} width={1000} height={1400} />)}
    </>
  );
}
