import { test } from "node:test";
import assert from "node:assert/strict";
import { bannerFromContent, decodeXml, parseYoutubeFeed, viewsLabel } from "./homeMedia.js";

const feed = `<?xml version="1.0"?><feed><title>ComixCatalog</title>
<entry><id>yt:video:A027M18_-6E</id><yt:videoId>A027M18_-6E</yt:videoId><title>Marvel made Santa Claus a mutant</title><published>2026-12-31T21:00:25+00:00</published><media:group><media:title>Marvel made Santa Claus a mutant</media:title><media:community><media:statistics views="1206"/></media:community></media:group></entry>
<entry><yt:videoId>K8k6I6fhdaY</yt:videoId><title>Christmas with Comics: 5 Holiday Issues &amp; Why They&#39;re Worth It</title><published>2026-12-27T21:00:33+00:00</published></entry>
<entry><yt:videoId>bad id!</yt:videoId><title>Broken</title></entry>
</feed>`;

test("parses entries, decodes titles and drops bad ids", () => {
  const shorts = parseYoutubeFeed(feed, "short");
  assert.equal(shorts.length, 2);
  assert.deepEqual(shorts[0], {
    id: "A027M18_-6E", kind: "short", title: "Marvel made Santa Claus a mutant", published: "2026-12-31T21:00:25+00:00", views: 1206,
    url: "https://www.youtube.com/shorts/A027M18_-6E", thumb: "https://i.ytimg.com/vi/A027M18_-6E/hqdefault.jpg",
  });
  assert.equal(shorts[1].title, "Christmas with Comics: 5 Holiday Issues & Why They're Worth It");
  assert.equal(shorts[1].views, null);
  assert.equal(parseYoutubeFeed(feed, "episode")[1].url, "https://www.youtube.com/watch?v=K8k6I6fhdaY");
  assert.deepEqual(parseYoutubeFeed("", "episode"), []);
  assert.equal(decodeXml("&quot;X&quot; &#x2014; &lt;b&gt;"), "\"X\" \u2014 <b>");
});

test("a blog banner is only a standalone image on the first line", () => {
  assert.equal(bannerFromContent("![Banner](https://x.supabase.co/b.png)\n\nText"), "https://x.supabase.co/b.png");
  assert.equal(bannerFromContent("Intro\n![Banner](https://x.supabase.co/b.png)"), null);
  assert.equal(bannerFromContent("![a](http://insecure/b.png)"), null);
  assert.equal(bannerFromContent(null), null);
});

test("view counts show only once they help", () => {
  assert.equal(viewsLabel(94), null);
  assert.equal(viewsLabel(null), null);
  assert.equal(viewsLabel(462), "462 views");
  assert.equal(viewsLabel(1206), "1.2K views");
  assert.equal(viewsLabel(48_900), "48K views");
  assert.equal(viewsLabel(2_450_000), "2.4M views");
});
