"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import { coverThumb } from "@/lib/coverThumb";
import { trackEvent } from "@/lib/analytics";
import VideoPlayer from "@/components/home/VideoPlayer";

function Note({ pick }) {
  if (!pick.noteLink || !pick.noteLinkHref) return pick.note;

  const [before, after] = pick.note.split(pick.noteLink.text);
  return (
    <>
      {before}
      <Link href={pick.noteLinkHref}>{pick.noteLink.text}</Link>
      {after}
    </>
  );
}

function CoverCard({ pick, onPlay }) {
  if (pick.video) {
    // A trailer or one of our videos: its thumbnail cropped to the card's
    // poster shape, played over the page.
    return (
      <button type="button" className="excited-status-art has-cover excited-video" onClick={() => onPlay(pick)} aria-label={`Play ${pick.title}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="excited-status-cover" src={`https://i.ytimg.com/vi/${pick.video}/hqdefault.jpg`} alt="" loading="lazy" decoding="async" />
        <span className="excited-play" aria-hidden="true" />
        {pick.status ? <span className="excited-status-pill">{pick.status}</span> : null}
      </button>
    );
  }

  if (pick.status) {
    return (
      <div className={`excited-status-art${pick.cover ? " has-cover" : ""}`}>
        {pick.cover ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            className="excited-status-cover"
            src={pick.cover}
            alt={`${pick.title} #1 cover`}
            loading="lazy"
            decoding="async"
          />
        ) : null}
        <span className="excited-status-pill">{pick.status}</span>
        {/* With press art the cover carries the title and the note names the
            creators; at card size the overlay would bury the art. */}
        {pick.cover ? null : (
          <>
            <strong>{pick.title}</strong>
            <div className="excited-creators">
              {(pick.creators ?? []).map((creator, index) => (
                <span key={creator.slug}>
                  {index > 0 ? " + " : null}
                  <Link href={`/creator/${creator.slug}`}>{creator.name}</Link>
                </span>
              ))}
            </div>
          </>
        )}
      </div>
    );
  }

  return (
    <div className={`excited-covers${pick.series.length > 1 ? " is-fan" : ""}`}>
      {pick.series.map((series) => (
        <Link
          href={`/series/${series.id}`}
          className="excited-cover-link"
          key={series.id}
          aria-label={`View ${series.title}`}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={coverThumb(series.cover)}
            alt={`${series.title} cover`}
            loading="lazy"
            decoding="async"
          />
        </Link>
      ))}
    </div>
  );
}

export default function ExcitedStrip({ picks = [] }) {
  const [playing, setPlaying] = useState(null);
  const close = useCallback(() => setPlaying(null), []);
  const play = (pick) => {
    setPlaying({ id: pick.video, title: pick.title, kind: "episode", ours: Boolean(pick.ours) });
    trackEvent("excited_play", { id: pick.video, key: pick.key });
  };
  if (picks.length < 3) return null;

  return (
    <section className="excited-section" aria-labelledby="excited-heading">
      <h2 id="excited-heading">What we&rsquo;re excited about</h2>
      <div className="excited-grid">
        {picks.map((pick) => (
          <article className="excited-card" key={pick.key}>
            <CoverCard pick={pick} onPlay={play} />
            <div className="excited-copy">
              <p className="excited-label">{pick.label}</p>
              <h3>{pick.title}</h3>
              <p className="excited-note">
                <Note pick={pick} />
              </p>
            </div>
          </article>
        ))}
      </div>
      {playing && <VideoPlayer video={playing} onClose={close} />}
    </section>
  );
}
