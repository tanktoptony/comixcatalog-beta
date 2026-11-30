// Short "what changed on the site" notes for the homepage Dispatch feed
// (src/components/HomeDispatch.js). Hand-written, newest first. Add an entry
// when something a collector would notice ships; keep each one to a title
// and a sentence or two, in plain words, no internal jargon. Blog posts
// show up in the same feed automatically and don't belong here.
//
// href is optional; point it at the place the change can be seen.

import { MEMBERSHIP_SALES_OPEN } from "@/lib/membershipSales";

export const SITE_NEWS = [
  {
    date: "2026-11-29",
    title: "Marketplace fees",
    body: "The marketplace fee is 8% of the sale including shipping. Founding Collectors keep 5% for life. Buyers pay no fees.",
    href: "/sell",
  },
  {
    date: "2026-11-21",
    title: "Badge rarity",
    body: "Your badges page shows how many collectors have each badge.",
  },
  {
    date: "2026-11-21",
    title: "Comments",
    body: "Talk about a book under its issue page, a list or a review. Replies and @mentions show up in your inbox.",
  },
  {
    date: "2026-11-21",
    title: "Lists",
    body: "Make a list of books, a reading order, your favorite covers, anything, and share the link.",
    href: "/lists",
  },
  {
    date: "2026-11-21",
    title: "Ratings and reviews",
    body: "Rate any issue from one to five stars and say why. Variants and newsstand copies share their issue's reviews.",
  },
  {
    date: "2026-11-20",
    title: "A feed of what collectors are adding",
    body: "Your shelf has a Collector feed: what the people you follow added, wanted, listed and finished. Switch to Everyone to see the whole site.",
  },
  {
    date: "2026-11-20",
    title: "Your wantlist, priced",
    body: "Your shelf shows your wantlist with guide prices next to each book, and any copy another collector has listed for sale.",
  },
  {
    date: "2026-11-20",
    title: "Which version is that copy?",
    body: "In your library, switch a copy to the newsstand, a later printing or a variant cover by tapping its cover or scanning its barcode. On issue pages, picking a variant switches the whole page to that edition.",
    href: "/library",
  },
  {
    date: "2026-11-20",
    title: "Marketplace listings with the details",
    body: "Each listing shows the guide value and how far under it the price is, key issue notes and the seller's record, with Buy now right in the browse rows.",
    href: "/marketplace",
  },
  {
    date: "2026-11-19",
    title: "Values from a real price guide",
    body: "Collection values now come from PriceCharting's guide, which is built from sold listings and matched to each copy's grade. Issue pages show the guide too.",
  },
  {
    date: "2026-11-19",
    title: "Trade matches",
    body: "Mark copies Open to trade and the Matches page finds collectors who have what you want and want what you have.",
    href: "/matches",
  },
  {
    date: "2026-11-19",
    title: "Who has it",
    body: "Issue pages show which collectors have the book, want it or are selling it, and you can message them about that exact book.",
  },
  {
    date: "2026-11-19",
    title: "Messages, no limits",
    body: "Messages have no send caps anymore, and you can see when yours was delivered and read.",
    href: "/inbox",
  },
  {
    date: "2026-11-19",
    title: "Export everything",
    body: "The PDF and CSV exports cover your whole collection now, and the PDF runs in series order.",
    href: "/library",
  },
  {
    date: "2026-11-12",
    title: "Your photos, right way up",
    body: "Photos you took of your own copies were coming out sideways in the insurance PDF. They print upright now, and covers no longer sit on top of the titles.",
    href: "/library",
  },
  {
    date: "2026-11-09",
    title: "Ranges reach the end of a run",
    body: "Select a range on a series page now shows the whole run first, so you can tap the last issue of a long one without hitting Show all.",
  },
  {
    date: "2026-11-03",
    title: "Buy now on the marketplace",
    body: "Set up payouts once and every book you list with a price and a condition gets a Buy now button. Buyers pay by card.",
    href: "/sell",
  },
  {
    date: "2026-11-02",
    title: "Barcode scanning for every member",
    body: "The Scan page has a Barcode tab. Line up the UPC and the small block next to it, or switch on Keep scanning for a stack. Barcode reads don't use your daily cover scans.",
    href: "/scan",
  },
  {
    date: "2026-11-02",
    title: "Your shelf",
    body: "Signed in, the home page shows your counts, what you added recently, what's new from your pull list and the runs you're closest to finishing.",
  },
  {
    date: "2026-11-01",
    title: "Search groups the editions",
    body: "Each series shows up once in search, with its trades and hardcovers grouped under it, and you can filter by format, decade and publisher.",
    href: "/search",
  },
  {
    date: "2026-11-01",
    title: "A pull list",
    body: "Hit + Add to pull list on any series page and its new issues show up on your pull list week by week. Got it adds one to your collection, Want puts it on your wantlist.",
    href: "/pull-list",
  },
  {
    date: "2026-10-31",
    title: "Bring your collection over",
    body: "The Switch page takes an export from CLZ, League of Comic Geeks or any spreadsheet and matches it to the catalog, grades, slabs and cert numbers included.",
    href: "/switch",
  },
  {
    date: "2026-10-24",
    title: "Nearly 7,000 more series",
    body: "The catalog picked up almost 7,000 US series it was missing this week, new books included: the Midnight line, Mind MGMT: New & Improved and The Forever Home are all in.",
    href: "/series/5f531b24-610e-4656-a9ed-654105fd65f8",
  },
  {
    date: "2026-10-23",
    title: "Badges",
    body: "Collecting now earns badges, 31 of them: milestones from your first issue up, keys from every age, full runs, slabs, the 9.8 Club and more. Your badges page shows how close you are to the next one, and you pick four to show on your profile.",
  },
  {
    date: "2026-10-23",
    title: "People you may know",
    body: "The People page suggests collectors with a reason attached: you collect the same runs, someone you follow follows them, you signed up through the same comic shop, or you live in the same city. There's also a list of other collectors who love the same publisher you do.",
    href: "/people",
  },
  {
    date: "2026-10-23",
    title: "A real inbox",
    body: "Conversations show a preview, unread ones stand out, and you can search them. New message lets you pick who to write to, threads are grouped by day, and Enter sends. Profiles have a Message button now too.",
    href: "/inbox",
  },
  {
    date: "2026-10-23",
    title: "Better link previews",
    body: "Share a profile, series, issue, creator or listing in a text or a post and it shows up as a proper ComixCatalog preview card instead of a bare link.",
  },
  {
    date: "2026-10-23",
    title: "A cleaner marketplace front",
    body: "The marketplace front page only features books with a price and a photo or cover, and it mixes sellers so one big lister can't fill a whole row.",
    href: "/marketplace",
  },
  {
    date: "2026-10-22",
    title: "Add a whole run at once",
    body: "On any series page, switch on Mark what you own, tap the issues you have or select a range, and add them all in one go.",
    href: "/series/51ee909e-99c3-49a0-871a-be0b79a8dcb5?own=1",
  },
  {
    date: "2026-10-22",
    title: "Key pages and printable checklists",
    body: "A run with keys now gets its own keys page, every key and why it matters, plus a printable checklist of the whole run with the keys marked. If you're signed in, what you own is already checked off.",
    href: "/series/51ee909e-99c3-49a0-871a-be0b79a8dcb5/keys",
  },
  {
    date: "2026-10-22",
    title: "A better insurance PDF",
    body: "Export PDF on your library now prints the real publisher, the cover and a short grade for every book. The total is labeled an estimate, because that's what it is.",
    href: "/library",
  },
  {
    date: "2026-10-19",
    title: "Can't find a book? Ask",
    body: "If something's missing from the catalog, request it and it goes to the front of the line for covers and data.",
    href: "/request",
  },
  {
    date: "2026-10-19",
    title: "Search goes all the way",
    body: "Reach the end of a search and you get links to the full runs of that title, instead of a dead end.",
    href: "/search",
  },
  {
    date: "2026-10-19",
    title: "Keys in the run grid",
    body: "Key issues are marked right in a series' issue grid, with the reason under the issue number. Major keys get a gold tag.",
    href: "/series/51ee909e-99c3-49a0-871a-be0b79a8dcb5",
  },
  {
    date: "2026-10-18",
    title: "Series pages, rebuilt",
    body: "Every series page now opens with the run at a glance: how many issues, how many keys, the years it ran, and how many times it's been reprinted. Below that is who wrote and drew it most, plus every other run of the same title.",
    href: "/series/51ee909e-99c3-49a0-871a-be0b79a8dcb5",
  },
  {
    date: "2026-10-18",
    title: "Every key issue on a timeline",
    body: "A series' key issues now sit on a timeline from the Golden Age to today, with the big ones shown larger. Hover a cover to see why it matters. On a phone, tap a decade to open its keys.",
    href: "/series/51ee909e-99c3-49a0-871a-be0b79a8dcb5",
  },
  {
    date: "2026-10-18",
    title: "Keys, double-checked",
    body: "I went through the keys in the 25 biggest series by hand: 33 promoted to major keys, 10 famous ones that were missing added (first Phoenix, Hobgoblin, Miles Morales and Negan among them), and a few junk entries ruled out. Issue pages now say what we decided and why.",
    href: "/issue/gcd-19911",
  },
  {
    date: "2026-10-18",
    title: "Cleaner search",
    body: "Search sticks to US editions now. Thousands of German, Brazilian, Italian and other local reprint editions of Marvel and DC books were crowding the results. They're out.",
    href: "/search",
  },
  {
    date: "2026-10-18",
    title: "The menu stays put",
    body: "The menu bar now stays at the top of the screen while you scroll, with cleaner icons, and it no longer wraps onto two lines on phones.",
  },
  {
    date: "2026-10-16",
    title: "Full issue pages",
    body: "Issue pages list every story inside with who wrote and drew it, the characters, the cover price and on-sale date, and any copies for sale.",
    href: "/issue/gcd-19911",
  },
  {
    date: "2026-10-12",
    title: "Find your friends",
    body: "Search for collectors by username or name, follow them, and see who follows you back. There's a Collectors to follow list on the People page if you want to follow a bunch at once, and the inbox icon now lights up when someone follows you.",
    href: "/people",
  },
  {
    date: "2026-10-12",
    title: "Scan a whole stack",
    body: "Shoot cover after cover without waiting, then check every match in one list, add grade, slab and price paid right there, and add them all at once. Single scans got the same optional details panel.",
    href: "/scan",
  },
  {
    date: "2026-10-12",
    title: "Mark a book sold",
    body: "Sold something? Mark it sold with what it went for. It comes off your shelf and into a private sold history only you can see. Listing a book now also nudges you to add a price and a photo of your copy.",
    href: "/library",
  },
  ...(MEMBERSHIP_SALES_OPEN ? [{
    date: "2026-10-12",
    title: "Collector+ is here",
    body: "The first 100 members still get Pro free for life, and most of those spots are still open. After that, supporting the site is Collector+, $4 a month or $36 a year. Everything you need to track a collection stays free either way.",
    href: "/upgrade",
  }] : []),
  {
    date: "2026-10-12",
    title: "A fresh coat of paint",
    body: "Account settings got rebuilt, everyone without a photo gets their own colorway of the CC badge, and big profiles load a lot faster.",
    href: "/account",
  },
  {
    date: "2026-10-09",
    title: "Know when someone writes",
    body: "When someone messages you, you get an email with a link to the conversation, at most one per conversation every few hours. Turn it off any time in your account settings. The inbox badge also clears the moment you read a message now, instead of a minute later.",
    href: "/account#notifications",
  },
  {
    date: "2026-10-09",
    title: "Report and block",
    body: "Every listing, profile and conversation has a Report link, and reports come straight to me. Every conversation has a Block button too. The Trust & Safety page has the short version of how to trade safely.",
    href: "/trust",
  },
  {
    date: "2026-10-09",
    title: "Marketplace prices are the seller's",
    body: "A listing shows the price the seller set, or Open to offers. It used to show an estimate from eBay asking prices when there was no price, which looked like a price and wasn't one.",
    href: "/marketplace",
  },
  {
    date: "2026-10-05",
    title: "Search forgives your typos",
    body: "Type \"cerbus\" and you get Cerebus. Spider-Man without the hyphen works, and so does a title with words missing or out of order, like \"street fighter ii animated\".",
    href: "/search",
  },
  {
    date: "2026-10-05",
    title: "Indie and 90s books you couldn't find",
    body: "Search was quietly hiding a lot of smaller publishers. Cerebus, Malibu's 1993 Street Fighter, Tokuma's Street Fighter II and more now show up and can go in your collection. If a book you own still won't come up, tell me and I'll add it.",
    href: "/search",
  },
  {
    date: "2026-10-05",
    title: "New issues land faster",
    body: "New issues of the series you collect, and of this month's releases, now get added to the catalog within a day or two instead of waiting on the featured list. A new issue of a series we already have covers for gets its cover the next day.",
  },
  {
    date: "2026-10-02",
    title: "Show the actual copy",
    body: "Add up to 10 photos of the exact book you're selling, front, back, spine and any defects, right from your phone. They're on the listing page next to the catalog cover, and location data is stripped from every photo before it's saved.",
    href: "/library?tab=for_sale",
  },
  {
    date: "2026-10-02",
    title: "Every copy gets its own page",
    body: "Click any book on the marketplace to see that exact copy: price and shipping, condition, notes, restored or signed, who's selling it and what else they have, plus other copies of the same issue.",
    href: "/marketplace",
  },
  {
    date: "2026-10-02",
    title: "Your wantlist, for sale",
    body: "When someone lists a book on your wantlist, it shows up first on the marketplace under From your wantlist, cheapest first, and your library's Wantlist tab tags it with how many are for sale and from how much.",
    href: "/marketplace",
  },
  {
    date: "2026-10-02",
    title: "Put a price on it",
    body: "Books you've listed for sale now have an Edit listing button in your library: set your price and shipping, add condition notes, flag restored or signed, and choose whether to take offers. Buyers see your price on the marketplace instead of an estimate.",
    href: "/library?tab=for_sale",
  },
  {
    date: "2026-10-02",
    title: "Watch your collection's value move",
    body: "Your library now charts its estimated value day by day, with the change over 30 days, 90 days or all time. It moves with the market even when your collection doesn't.",
    href: "/library",
  },
  {
    date: "2026-10-01",
    title: "Browse the marketplace like a record bin",
    body: "Search it, or click through by publisher, then series, then grade, format, decade or price, with counts on every filter. The front page now shows what just got listed, what's most wanted, and the most valuable books for sale.",
    href: "/marketplace",
  },
  {
    date: "2026-10-01",
    title: "The marketplace is open (beta)",
    body: "List books straight from your collection, or everything at once. Each one shows up on the Marketplace and on its issue page, and buyers make an offer by message.",
    href: "/marketplace",
  },
  {
    date: "2026-10-01",
    title: "Search got about 40 times lighter",
    body: "Results and shelves now load small cover images. An X-Men search went from 134 MB of downloads to about 3 MB, and pages show up in around a second.",
    href: "/search?q=x-men",
  },
  {
    date: "2026-10-01",
    title: "Your library opens instantly",
    body: "We keep a copy on your device and refresh it in the background. Collections over 1,000 books now load in full, too.",
    href: "/library",
  },
  {
    date: "2026-09-30",
    title: "Share your shelf to Instagram Stories",
    body: "Make a Story card of your collection, ready to post.",
    href: "/start",
  },
];
