// The homepage's "What we're excited about" cards. Tony, 2027-01-02: refresh
// it regularly with upcoming comics, books, movies and shows, and our own
// videos. Each Monday Claude drafts a set on a page, Tony ticks the ones to
// run, and only those land here.
//
// A pick is one of:
//   - catalog series: seriesGcdIds (cards show their covers, link the series)
//   - announced book: status (the pill) plus optional cover (press art)
//   - video: video (a YouTube id) plus status; plays in the page's player.
//     ours: true for our own channel's videos (the player offers Subscribe).
// from / until (YYYY-MM-DD, UTC, inclusive) keep a card up only while it is
// current, so a show drops off after it airs with no edit needed.
// Week of Jan 4, 2027, Tony's picks from the Monday draft. Dates checked
// against the studios' and publishers' own announcements.
export const EXCITED_PICKS = [
  {
    key: "yfnsm-s2",
    label: "Disney+",
    title: "Your Friendly Neighborhood Spider-Man, season 2",
    status: "Disney+ \u00b7 Jan 13",
    // Marvel Entertainment's official season 2 trailer.
    video: "vRq5f75XuyU",
    until: "2027-01-27",
    note: "Season 2 lands January 13 on Disney+. Peter gets the symbiote, Gwen Stacy shows up, and Charlie Cox's Daredevil is back. Marvel put the first two episodes of season 1 on YouTube for free, so there's time to catch up.",
  },
  {
    key: "magneto",
    label: "Marvel",
    title: "Magneto: End of Days",
    status: "Out Feb 3",
    // Marvel's NYCC 2026 press art (Andrea Sorrentino, Cover A). Not in
    // ComicVine or GCD yet; swap to seriesGcdIds once the series exists.
    cover: "/img/upcoming/magneto-end-of-days-1.jpg",
    creators: [
      { slug: "brian-michael-bendis", name: "Brian Michael Bendis" },
      { slug: "andrea-sorrentino", name: "Andrea Sorrentino" },
    ],
    until: "2027-03-03",
    note: "Bendis and Sorrentino, eight issues, Magneto across his whole life. #1 is out February 3. Start clearing shelf space.",
  },
  {
    key: "pp-magneto",
    label: "Our video",
    title: "How Powerful Is Magneto, Really?",
    status: "Power Profile",
    video: "hxGRBypv0ts",
    ours: true,
    until: "2027-02-17",
    note: "Before End of Days starts, our Power Profile on what Magneto can actually do, from the 60s to now.",
  },
  {
    key: "roam",
    label: "Image",
    title: "Roam",
    status: "Out Feb 24",
    // Image's Cover A by Cliff Chiang, from the October 2026 announcement.
    cover: "/img/upcoming/roam-1.jpg",
    until: "2027-03-17",
    note: "Brian K. Vaughan and Cliff Chiang, the Paper Girls team, back together. #1 is 50 pages and hits shops February 24.",
  },
  {
    key: "invincible-s5",
    label: "Prime Video",
    title: "Invincible, season 5",
    status: "Prime \u00b7 Feb 17",
    // Prime Video's official Burger Mart teaser (Nov 19, 2026).
    video: "8OomIu5JJwQ",
    until: "2027-03-03",
    note: "Season 5 starts February 17 on Prime Video. Jack Quaid joins as Gravitator, and season 6 is already ordered. The teaser is an argument at Burger Mart, because of course it is.",
  },
  {
    key: "absolute-justice",
    label: "DC",
    title: "Absolute Justice",
    status: "Out Apr 7",
    // DC's main cover by Juan Ferreyra, from the February 2027 solicitations.
    cover: "/img/upcoming/absolute-justice-1.jpg",
    until: "2027-04-28",
    note: "The Absolute Universe's first crossover, five issues from Jason Aaron and Juan Ferreyra. It's out April 7, so ask your shop to hold one.",
  },
];

export function excitedSeriesGcdIds(picks = EXCITED_PICKS) {
  return [
    ...new Set(
      picks.flatMap((pick) => [
        ...(pick.seriesGcdIds ?? []),
        ...(pick.noteLink ? [pick.noteLink.seriesGcdId] : []),
      ])
    ),
  ];
}

export function todayUtc(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

export function isPickLive(pick, today = todayUtc()) {
  if (pick.from && today < pick.from) return false;
  if (pick.until && today > pick.until) return false;
  return true;
}

export function resolveExcitedPicks(seriesByGcdId, picks = EXCITED_PICKS, today = todayUtc()) {
  const resolved = picks.filter((pick) => isPickLive(pick, today)).flatMap((pick) => {
    if (pick.video || pick.status) {
      return [{ ...pick, series: [] }];
    }

    const series = (pick.seriesGcdIds ?? [])
      .map((gcdId) => seriesByGcdId.get(gcdId))
      .filter((row) => row?.cover);

    if (series.length === 0) return [];

    const noteLinkSeries = pick.noteLink
      ? seriesByGcdId.get(pick.noteLink.seriesGcdId)
      : null;

    return [{
      ...pick,
      series,
      noteLinkHref: noteLinkSeries?.id ? `/series/${noteLinkSeries.id}` : null,
    }];
  });

  return resolved.length >= 3 ? resolved : [];
}
