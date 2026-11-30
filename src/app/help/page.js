import Link from "next/link";
import { VIDEO_GUIDES, youtubeThumbUrl, youtubeWatchUrl } from "@/lib/videoGuides";
import TourButton from "./TourButton";

export const metadata = {
  title: "Help Center",
};

export default function HelpPage() {
  return (
    <main className="page">
      <section className="cc-form-card" style={{ maxWidth: 640 }}>
        <h1 className="cc-form-title">Help Center</h1>
        <p className="cc-form-sub">
          ComixCatalog is in active development by a solo team. The fastest way
          to get a real answer is direct contact. Email and Discord are both read
          daily.
        </p>

        <div className="help-tour">
          <span>New here, or skipped the walkthrough?</span>
          <TourButton />
        </div>

        <ul className="help-channels">
          <HelpChannel
            label="Email"
            value="comixcatalog@gmail.com"
            href="mailto:comixcatalog@gmail.com"
            note="Best for bug reports, account issues, anything you'd rather not say in public."
          />
          <HelpChannel
            label="Discord"
            value="discord.gg/aQruGVnD3y"
            href="https://discord.gg/aQruGVnD3y"
            external
            note="Real-time community + support. Quickest for short questions and feature ideas."
          />
          <HelpChannel
            label="Status"
            value="comixcatalog.com/status"
            href="/status"
            note="Live operational state. Check here first if something looks broken."
          />
        </ul>

        {VIDEO_GUIDES.length > 0 && (
          <>
            <h2 className="md-h2" style={{ marginTop: 32 }}>Video guides</h2>
            <p className="cc-form-sub">Short walkthroughs of the site, recorded on the real thing.</p>
            <ul className="help-videos">
              {VIDEO_GUIDES.map((v) => (
                <li key={v.youtubeId}>
                  <a
                    href={youtubeWatchUrl(v.youtubeId)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="help-video"
                  >
                    <span className="help-video-thumb">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={youtubeThumbUrl(v.youtubeId)} alt="" loading="lazy" />
                      <span className="help-video-play" aria-hidden="true" />
                    </span>
                    <span className="help-video-text">
                      <span className="help-video-title">{v.title}</span>
                      {v.blurb && <span className="help-video-blurb">{v.blurb}</span>}
                      {v.minutes && <span className="help-video-meta">{v.minutes} min · YouTube</span>}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          </>
        )}

        <h2 className="md-h2" style={{ marginTop: 32 }}>Common questions</h2>

        <div className="help-faq">
          <FaqItem
            q="How do I add a comic to my collection?"
            a={
              <>
                Search for the issue or series, open the issue page, and click{" "}
                <strong>Add to Collection</strong>. From there you can record
                grade, slab cert number, purchase price, and notes via the
                inline grade editor.
              </>
            }
          />
          <FaqItem
            q="How do I track a comic on my wantlist?"
            a={
              <>
                Same flow as collection, but click{" "}
                <strong>Add to Wishlist</strong> instead. Your wantlist is
                visible on your public profile (unless you turn that off in
                profile privacy settings).
              </>
            }
          />
          <FaqItem
            q="Why is a cover missing on a series page?"
            a={
              <>
                Cover ingestion runs from ComicVine over time. If a run hasn&apos;t
                been pulled yet, individual issues will show without art. The
                rest of the data (issue numbers, dates, publishers) comes from
                the Grand Comics Database.
              </>
            }
          />
          <FaqItem
            q="Can I buy and sell comics here?"
            a={
              <>
                Yes, in beta. Anyone can list books from their collection for
                sale and browse the{" "}
                <Link href="/marketplace" className="md-a">Marketplace</Link>,
                and buyers can check out with Buy now or message a seller to
                make an offer. Buyers pay no fees. On Buy now sales the platform
                fee is 8% of the sale including shipping. Founding Collectors pay
                5% for life. Deals by message carry no ComixCatalog fee.{" "}
                <Link href="/trust" className="md-a">Trust &amp; Safety</Link>{" "}
                covers how orders are protected and how to trade safely by
                message.
              </>
            }
          />
          <FaqItem
            q="How do I delete my account?"
            a={
              <>
                Email <a href="mailto:comixcatalog@gmail.com" className="md-a">comixcatalog@gmail.com</a>{" "}
                from your account address and your data will be wiped within 7
                days, per the privacy policy.
              </>
            }
          />
        </div>

        <p className="cc-hint" style={{ marginTop: 28 }}>
          Don&rsquo;t see your question? Email or Discord. Answers usually
          come the same day.
        </p>

        <div style={{ marginTop: 24 }}>
          <Link href="/" className="cc-submit">
            Back to home
          </Link>
        </div>
      </section>
    </main>
  );
}

function HelpChannel({ label, value, href, external, note }) {
  const linkProps = external
    ? { target: "_blank", rel: "noopener noreferrer" }
    : {};
  const Tag = external || href.startsWith("mailto:") ? "a" : Link;
  return (
    <li className="help-channel">
      <span className="help-channel-label">{label}</span>
      <Tag href={href} className="help-channel-link" {...linkProps}>
        {value}
      </Tag>
      <span className="help-channel-note">{note}</span>
    </li>
  );
}

function FaqItem({ q, a }) {
  return (
    <details className="help-faq-item">
      <summary>{q}</summary>
      <div className="help-faq-answer">{a}</div>
    </details>
  );
}
