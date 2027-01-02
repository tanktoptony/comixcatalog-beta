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
export const EXCITED_PICKS = [
  {
    key: "midnight",
    label: "Marvel",
    title: "Midnight Spider-Man, X-Men, Fantastic Four",
    seriesGcdIds: [240077, 240953, 240078],
    note: "Marvel's new horror line. Hickman on X-Men, Percy on Fantastic Four, and Peter Parker turned into an actual spider. Sleep is overrated.",
  },
  {
    key: "magneto",
    label: "Marvel",
    title: "Magneto: End of Days",
    status: "Coming February 2027",
    // Marvel's NYCC 2026 press art (Andrea Sorrentino, Cover A). Not in
    // ComicVine or GCD yet; swap to seriesGcdIds once the series exists.
    cover: "/img/upcoming/magneto-end-of-days-1.jpg",
    creators: [
      { slug: "brian-michael-bendis", name: "Brian Michael Bendis" },
      { slug: "andrea-sorrentino", name: "Andrea Sorrentino" },
    ],
    note: "Bendis and Sorrentino, eight issues, Magneto across his whole life. February 2027. Start clearing shelf space.",
  },
  {
    key: "mind-mgmt",
    label: "Oni Press",
    title: "Mind MGMT: New & Improved",
    seriesGcdIds: [239340],
    note: "Matt Kindt brought back the strangest spy book ever made. The first issues are print only, so go see your shop.",
  },
  {
    key: "forever-home",
    label: "Oni Press",
    title: "The Forever Home",
    seriesGcdIds: [240351],
    note: "Christian Ward and Sami Kivelä. A billionaire seals his family away while the world ends. Something gets in. #2 just landed.",
  },
  {
    key: "absolute-batman",
    label: "DC",
    title: "Absolute Batman",
    seriesGcdIds: [216143],
    note: "Still the book everyone argues about at the counter. Snyder and Dragotta, plus Snyder's Absolute backup in Batman of Two Worlds.",
    noteLink: {
      text: "Batman of Two Worlds",
      seriesGcdId: 239764,
    },
  },
  {
    key: "absolute-catwoman",
    label: "DC",
    title: "Absolute Catwoman",
    seriesGcdIds: [237099],
    note: "Che Grayson and Bengal's Selina. #1 went back to press for a second printing. The Absolute line keeps landing.",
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
