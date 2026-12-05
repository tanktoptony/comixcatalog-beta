"use client";

import Image from "next/image";
import Link from "next/link";
import NewsletterSignup from "@/components/NewsletterSignup";

// Footer columns, slimmed 2026-10-01: one link per destination (Collectors
// was listed twice, Database duplicated the header search), grouped by what
// a visitor is trying to do. `todo` entries are hidden until the page exists.
const COLUMNS = [
  {
    title: "Explore",
    links: [
      { label: "Search the database", href: "/search" },
      { label: "Marketplace (beta)", href: "/marketplace" },
      // The three /reads articles stay live and in the sitemap; the footer
      // slot goes to the channel, which is where the "articles" are now.
      { label: "Videos", href: "https://www.youtube.com/@comixcatalog" },
      { label: "Blog", href: "/blog" },
    ],
  },
  {
    title: "Your collection",
    links: [
      { label: "Collection", href: "/library" },
      { label: "Wantlist", href: "/library?tab=wishlist" },
      { label: "Scan a cover", href: "/scan" },
      { label: "Request a book", href: "/request" },
      { label: "Submission Guidelines", href: "/contribute/guidelines", todo: true },
    ],
  },
  {
    title: "ComixCatalog",
    links: [
      { label: "About", href: "/start" },
      { label: "Founding Collectors", href: "/founding-collectors" },
      { label: "Privacy", href: "/privacy" },
      { label: "Terms", href: "/terms" },
      { label: "Help Center", href: "/help", todo: true },
      { label: "Seller Resources", href: "/sell", todo: true },
      { label: "Community Guidelines", href: "/community/guidelines", todo: true },
      { label: "Trust Center", href: "/trust", todo: true },
      { label: "System Status", href: "/status", todo: true },
    ],
  },
];

// Real social/contact links pulled from the homepage. Only platforms we
// actually use today — Facebook and X/Twitter intentionally absent.
const SOCIALS = [
  {
    label: "Discord",
    href: "https://discord.gg/aQruGVnD3y",
    icon: "/icons/discord.svg",
    external: true,
  },
  {
    label: "Reddit",
    href: "https://www.reddit.com/r/comixcatalog",
    icon: "/icons/reddit.svg",
    external: true,
  },
  {
    label: "Instagram",
    href: "https://www.instagram.com/comixcatalog",
    icon: "/icons/instagram.svg",
    external: true,
  },
  {
    label: "YouTube",
    href: "https://www.youtube.com/@comixcatalog",
    icon: "/icons/youtube.svg",
    external: true,
  },
  {
    label: "Email",
    href: "mailto:comixcatalog@gmail.com",
    icon: "/icons/mail.svg",
    external: false,
  },
];

export default function Footer() {
  const year = new Date().getFullYear();

  return (
    <footer className="site-footer">
      <div className="footer-inner">
        <div className="footer-columns">
          {COLUMNS.map((col) => (
            <nav key={col.title} className="footer-col" aria-label={col.title}>
              <p className="footer-col-title">{col.title}</p>
              <ul className="footer-col-list">
                {col.links.filter((link) => !link.todo).map((link) => (
                  <li key={link.label}>
                    <Link href={link.href} className="footer-link">
                      {link.label}
                    </Link>
                  </li>
                ))}
              </ul>
            </nav>
          ))}

          {/* 4th column: newsletter + socials. The form was hidden from
              2026-08 until sending existed; scripts/sendNewsletter.js and
              the unsubscribe route landed 2026-09-22, so it is back. */}
          <div className="footer-col footer-col-newsletter">
            <p className="footer-col-title">Newsletter</p>
            <p className="footer-newsletter-blurb">
              What got added, what got fixed, and which books to go find.
              Every few weeks, from the guy who builds this. No spam, one-click out.
            </p>
            <NewsletterSignup source="footer" compact />

            <p className="footer-col-title" style={{ marginTop: "18px" }}>Follow</p>

            <div className="footer-socials" aria-label="Follow ComixCatalog">
              {SOCIALS.map((s) => (
                <a
                  key={s.label}
                  href={s.href}
                  className="footer-social"
                  aria-label={s.label}
                  title={s.label}
                  {...(s.external
                    ? { target: "_blank", rel: "noreferrer" }
                    : {})}
                >
                  <Image
                    src={s.icon}
                    alt=""
                    width={20}
                    height={20}
                    aria-hidden="true"
                  />
                </a>
              ))}
            </div>
          </div>
        </div>

        <div className="footer-divider" aria-hidden="true" />


        <div className="footer-bottom">
          <Link href="/" className="footer-brand">
            <Image
              src="/img/logos/cc_badge.png"
              alt=""
              width={36}
              height={36}
              className="footer-badge"
            />
            <span className="footer-brand-text">ComixCatalog</span>
          </Link>

          <p className="footer-tag">
            Built in Chicago by collectors, for collectors.
          </p>

          <div className="footer-meta">
            <p className="footer-copyright">
              © {year} ComixCatalog. All rights reserved.
            </p>
            <p className="footer-meta-line">
              <a href="mailto:comixcatalog@gmail.com" className="footer-meta-link">
                comixcatalog@gmail.com
              </a>
            </p>
            {/* PriceCharting's terms (2026-11-10) ask for a logo or text
                credit; issue pages also link each book's own page. */}
            <p className="footer-meta-line">
              <a href="https://www.pricecharting.com/" target="_blank" rel="noopener" className="footer-meta-link footer-pc-credit">
                <Image src="/img/partners/pricecharting.svg" alt="" width={18} height={16} aria-hidden="true" />
                Price data by PriceCharting
              </a>
            </p>
          </div>
        </div>
      </div>
    </footer>
  );
}
