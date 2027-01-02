/* eslint-disable @next/next/no-img-element */
"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { YOUTUBE_CHANNEL_URL, YOUTUBE_SUBSCRIBE_URL, viewsLabel } from "@/lib/homeMedia";
import { trackEvent } from "@/lib/analytics";
import styles from "./ChannelDesk.module.css";

const DAY = 86400000;
const shortDate = (value) => value ? new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric" }) : "";
const isNew = (value) => value && Date.now() - new Date(value).getTime() < 7 * DAY;

// Plays a video over the page instead of sending the visitor off to YouTube
// (Tony: members shouldn't need separate windows to use the site).
function Player({ video, onClose }) {
  const closeRef = useRef(null);
  useEffect(() => {
    const onKey = (event) => { if (event.key === "Escape") onClose(); };
    document.addEventListener("keydown", onKey);
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    return () => { document.removeEventListener("keydown", onKey); document.body.style.overflow = previous; };
  }, [onClose]);
  return (
    <div className={styles.playerBackdrop} onClick={onClose}>
      <div className={`${styles.player} ${video.kind === "short" ? styles.playerShort : ""}`} role="dialog" aria-modal="true" aria-label={video.title} onClick={(event) => event.stopPropagation()}>
        <div className={styles.frame}>
          <iframe src={`https://www.youtube-nocookie.com/embed/${encodeURIComponent(video.id)}?autoplay=1&rel=0&modestbranding=1`} title={video.title} allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowFullScreen />
        </div>
        <div className={styles.playerBar}>
          <strong>{video.title}</strong>
          <a href={YOUTUBE_SUBSCRIBE_URL} target="_blank" rel="noopener" onClick={() => trackEvent("channel_subscribe", { from: "player" })}>Subscribe on YouTube</a>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Close video">Close</button>
        </div>
      </div>
    </div>
  );
}

// episodes / shorts / posts from getHomeMedia(). variant "shelf" sits inside
// Your shelf (members); "home" is the signed-out homepage band.
export default function ChannelDesk({ episodes = [], shorts = [], posts = [], variant = "home" }) {
  const [playing, setPlaying] = useState(null);
  const stripRef = useRef(null);
  const close = useCallback(() => setPlaying(null), []);
  const play = (video, from) => { setPlaying(video); trackEvent("channel_play", { kind: video.kind, id: video.id, from }); };
  const scroll = (direction) => stripRef.current?.scrollBy({ left: direction * stripRef.current.clientWidth * 0.8, behavior: "smooth" });
  if (!episodes.length && !shorts.length && !posts.length) return null;
  const [lead, ...more] = episodes;
  return (
    <section className={`${styles.desk} ${variant === "shelf" ? styles.shelf : ""}`} aria-labelledby="channel-desk-title">
      <header className={styles.head}>
        <div>
          <p className={styles.kicker}>On the channel and the blog</p>
          <h2 id="channel-desk-title">New from ComixCatalog</h2>
        </div>
        <div className={styles.headLinks}>
          <a href={YOUTUBE_SUBSCRIBE_URL} target="_blank" rel="noopener" className={styles.subscribe} onClick={() => trackEvent("channel_subscribe", { from: variant })}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M23 7.2a3 3 0 0 0-2.1-2.1C19 4.6 12 4.6 12 4.6s-7 0-8.9.5A3 3 0 0 0 1 7.2 31 31 0 0 0 .6 12 31 31 0 0 0 1 16.8a3 3 0 0 0 2.1 2.1c1.9.5 8.9.5 8.9.5s7 0 8.9-.5a3 3 0 0 0 2.1-2.1 31 31 0 0 0 .4-4.8 31 31 0 0 0-.4-4.8ZM9.7 15.1V8.9l5.8 3.1Z" /></svg>
            Subscribe
          </a>
          <Link href="/blog" className={styles.more}>All posts</Link>
        </div>
      </header>

      <div className={styles.grid}>
        {lead && (
          <div className={styles.leadCol}>
            <button type="button" className={styles.lead} onClick={() => play(lead, "lead")}>
              <span className={styles.thumb}>
                <img src={lead.thumb} alt="" loading="lazy" />
                <span className={styles.playButton} aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg></span>
                {isNew(lead.published) && <span className={styles.newTag}>New episode</span>}
              </span>
              <span className={styles.leadText}>
                <strong>{lead.title}</strong>
                <small>{[shortDate(lead.published), viewsLabel(lead.views)].filter(Boolean).join(" · ")}</small>
              </span>
            </button>
            {more.length > 0 && (
              <ul className={styles.moreEpisodes}>
                {more.slice(0, 3).map((video) => (
                  <li key={video.id}>
                    <button type="button" onClick={() => play(video, "more")}>
                      <span className={styles.miniThumb}><img src={video.thumb} alt="" loading="lazy" /></span>
                      <span><strong>{video.title}</strong><small>{shortDate(video.published)}</small></span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {posts.length > 0 && (
          <div className={styles.blogCol}>
            <h3>On the blog</h3>
            <ul>
              {posts.map((post) => (
                <li key={post.href}>
                  <Link href={post.href} className={styles.post}>
                    <span className={styles.postImg}>{post.banner ? <img src={post.banner} alt="" loading="lazy" /> : <span aria-hidden="true">CC</span>}</span>
                    <span>
                      <strong>{post.title}</strong>
                      {post.excerpt && <span className={styles.excerpt}>{post.excerpt}</span>}
                      <small>{shortDate(post.date)}{isNew(post.date) ? " · New" : ""}</small>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {shorts.length > 0 && (
        <div className={styles.shortsBlock}>
          <div className={styles.shortsHead}>
            <h3>Shorts</h3>
            <div className={styles.arrows}>
              <button type="button" onClick={() => scroll(-1)} aria-label="Earlier Shorts">‹</button>
              <button type="button" onClick={() => scroll(1)} aria-label="More Shorts">›</button>
            </div>
          </div>
          <ul className={styles.shorts} ref={stripRef}>
            {shorts.map((video) => (
              <li key={video.id}>
                <button type="button" className={styles.short} onClick={() => play(video, "shorts")}>
                  <span className={styles.shortThumb}><img src={video.thumb} alt="" loading="lazy" />{viewsLabel(video.views) && <span className={styles.views}>{viewsLabel(video.views)}</span>}</span>
                  <strong>{video.title}</strong>
                </button>
              </li>
            ))}
            <li>
              <a className={styles.allShorts} href={`${YOUTUBE_CHANNEL_URL}/shorts`} target="_blank" rel="noopener">Every Short on YouTube</a>
            </li>
          </ul>
        </div>
      )}
      {playing && <Player video={playing} onClose={close} />}
    </section>
  );
}
