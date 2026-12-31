import { chooseSeries, issueKey, issueNumberOrFilter, matchIssue, normalizeKey } from "../csvImport/matchRow.js";
import { closestGiveaways, commaTheAlias, coverLetterRetries, giveawayEvent, GIVEAWAY_NAME_PATTERNS, giveawayTitle, importIssueNumber, innerTheDropped, legacySeriesAlias, mergeCoverLetterResults, narrowHolders, publisherNameDropped, seriesFormatLabel, shownNumber, titleSpellings } from "./import.js";

const SERIES_COLUMNS = "id,gcd_id,title,title_normalized,year_start_cached,year_end_cached,issue_count_cached,resolved_publisher_cached,us_market";

// A title is looked up with and without a leading "The": exports and the
// catalog disagree on it ("Amazing Spider-Man" vs "The Amazing Spider-Man").
// Crossover titles are also looked up with "versus"/"vs." swapped
// (titleSpellings).
function titleKeys(title) {
  return [...new Set(titleSpellings(title).flatMap((text) => {
    const bare = text.replace(/^the\s+/i, "");
    return [normalizeKey(text), normalizeKey(bare), normalizeKey(`The ${bare}`)];
  }))].filter(Boolean);
}

// The spellings of an issue number worth asking the database for. matchIssue
// then applies the real comparison (punctuation and leading zeros ignored).
// The number as written is asked for too: issue_number is compared exactly
// and issueKey lowercases, so "20.NOW" was asked for only as "20.now".
function numberSpellings(issue) {
  const written = importIssueNumber(issue);
  const { raw, reduced } = issueKey(written);
  const out = new Set([written, written.toUpperCase(), raw, reduced]);
  if (/^\d+$/.test(reduced)) for (const pad of ["0", "00"]) out.add(`${pad}${reduced}`);
  return [...out].filter(Boolean);
}

function candidate(series, formats) {
  return {
    series_gcd_id: series.gcd_id, title: series.title, year_start: series.year_start_cached,
    publisher: series.resolved_publisher_cached, issue_count: series.issue_count_cached,
    format: seriesFormatLabel(formats.get(Number(series.gcd_id))),
  };
}

function label(series, issueNumber) {
  return `${series.title}${series.year_start_cached ? ` (${series.year_start_cached})` : ""} #${shownNumber(issueNumber)}`;
}

// A one-book series' issue is often "[nn]", which reads badly after a "#".
function oneBookLabel(series, issue) {
  const number = String(issue?.issue_number ?? "").trim();
  const base = `${series.title}${series.year_start_cached ? ` (${series.year_start_cached})` : ""}`;
  return !number || /^\[\s*nn\s*\]$/i.test(number) ? base : `${base} #${number}`;
}

const uniqueSeries = (list) => [...new Map(list.map((series) => [series.gcd_id, series])).values()];
const yearOf = (value) => Number(String(value ?? "").slice(0, 4)) || null;

// Giveaway books a title finds only by a second route, asked for only when
// its own spellings place nothing: same-year one-book series whose name
// carries the event and every word that names the book (giveawayTitle,
// closestGiveaways). This lookup only adds matches, so a failed one is
// logged and skipped. At most 40 titles per batch are looked up.
async function lookupFallbackSeries(supabase, titles) {
  const found = new Map();
  const lookups = titles.filter(giveawayTitle).slice(0, 40).map(async (title) => {
    const giveaway = giveawayTitle(title);
    let query = supabase.from("series").select(SERIES_COLUMNS).not("gcd_id", "is", null)
      .eq("year_start_cached", giveaway.year).lte("issue_count_cached", 1)
      .or(GIVEAWAY_NAME_PATTERNS.map((pattern) => `title.ilike."${pattern}"`).join(",")).limit(50);
    for (const word of giveaway.words) query = query.ilike("title", `%${word}%`);
    const { data, error } = await query;
    if (error) return console.error("import resolve: giveaway lookup skipped", error.message);
    found.set(title, closestGiveaways((data ?? []).filter((series) => giveawayEvent(series.title) === giveaway.event), giveaway.words));
  });
  for (let start = 0; start < lookups.length; start += 8) await Promise.all(lookups.slice(start, start + 8));
  return found;
}

// Resolves export rows to catalog issues without writing anything.
//
// Rows carry series_year (from a title like "X-Men (1991)") and issue_year
// (the cover or release date column) separately. A series year names the
// volume outright. Without one, the decision is made among the volumes that
// actually have the issue number: one holder wins, otherwise the issue's
// own cover year, then the publisher, narrow it down. Only a real tie asks
// the collector to pick, and only between volumes that have the issue.
//
// Issues are fetched per title for just the numbers in the batch, never as
// whole issue lists: a title like Superman has dozens of volumes, and
// loading every list made a 200-row batch take 49 seconds.
//
// Shared by POST /api/import/resolve and the AI fallback in
// POST /api/import/suggest, so an AI proposal is only accepted when this
// same matcher finds it in the catalog. Throws on a read error.
//
// A row whose issue number carries a cover letter ("01A", "300B") and isn't
// found as written gets a second pass with the bare number (splitCoverLetter).
//
// A row with no issue number is a one-book series (a trade, an omnibus, a
// one-shot): it matches only a series with exactly one issue, from the row's
// year when it has one, and never while a longer run of that title was
// coming out that year, since the book could be any issue of it.
export async function resolveImportRows(supabase, rows) {
  const results = await resolveOnce(supabase, rows);
  const retries = coverLetterRetries(rows, results);
  if (!retries.length) return results;
  return mergeCoverLetterResults(results, retries, await resolveOnce(supabase, retries.map(({ row }) => row)));
}

async function resolveOnce(supabase, rows) {
  const seriesByTitle = new Map();
  const wantedTitles = [...new Set(rows.filter((row) => !row.series_gcd_id)
    .flatMap((row) => [row.series, legacySeriesAlias(row.series, row.issue), commaTheAlias(row.series), innerTheDropped(row.series), publisherNameDropped(row.series)].filter(Boolean).flatMap(titleKeys)))];
  for (let start = 0; start < wantedTitles.length; start += 100) {
    const chunk = wantedTitles.slice(start, start + 100);
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from("series").select(SERIES_COLUMNS)
        .in("title_normalized", chunk).not("gcd_id", "is", null).order("id").range(from, from + 999);
      if (error) throw new Error(`Could not read the catalog: ${error.message}`);
      for (const series of data ?? []) {
        if (!seriesByTitle.has(series.title_normalized)) seriesByTitle.set(series.title_normalized, []);
        seriesByTitle.get(series.title_normalized).push(series);
      }
      if ((data?.length ?? 0) < 1000) break;
    }
  }

  const chosenIds = [...new Set(rows.map((row) => Number(row.series_gcd_id)).filter(Number.isFinite))];
  const chosenById = new Map();
  if (chosenIds.length) {
    const { data, error } = await supabase.from("series").select(SERIES_COLUMNS).in("gcd_id", chosenIds);
    if (error) throw new Error(`Could not read chosen volumes: ${error.message}`);
    for (const series of data ?? []) chosenById.set(Number(series.gcd_id), series);
  }

  const seriesTitled = (title) => uniqueSeries(titleKeys(title).flatMap((key) => seriesByTitle.get(key) ?? []));

  // Each row's candidate volumes, then one issue query per group of rows
  // that share the same candidates. The fallback pool (a legacy alias, the
  // indicia name, the title without an inner "The" or a publisher in
  // brackets, a giveaway) is only used
  // when no series in the row's own pool has the issue.
  const poolFor = rows.map((row) => {
    if (row.series_gcd_id) {
      const series = chosenById.get(Number(row.series_gcd_id));
      return series ? [series] : [];
    }
    return seriesTitled(row.series);
  });
  const aliasPoolFor = rows.map((row) => {
    if (row.series_gcd_id) return [];
    return uniqueSeries([legacySeriesAlias(row.series, row.issue), commaTheAlias(row.series), innerTheDropped(row.series), publisherNameDropped(row.series)].filter(Boolean).flatMap(seriesTitled));
  });
  const issuesBySeries = new Map();
  const fetchIssues = async (indexes) => {
    const groups = new Map();
    for (const index of indexes) {
      const ids = [...new Set([...poolFor[index], ...aliasPoolFor[index]].map((series) => series.gcd_id))].sort((a, b) => a - b);
      if (!ids.length || !importIssueNumber(rows[index].issue)) continue;
      const key = ids.join(",");
      if (!groups.has(key)) groups.set(key, { ids, numbers: new Set() });
      for (const spelling of numberSpellings(rows[index].issue)) groups.get(key).numbers.add(spelling);
    }
    for (const { ids, numbers } of groups.values()) {
      const spellings = [...numbers];
      // 25 spellings per query keeps the or-filter (five conditions each,
      // including GCD's legacy and bracket forms) well inside URL limits.
      for (let start = 0; start < ids.length; start += 100) {
        const idChunk = ids.slice(start, start + 100);
        for (let at = 0; at < spellings.length; at += 25) {
          const filter = issueNumberOrFilter(spellings.slice(at, at + 25));
          if (!filter) continue;
          for (let from = 0; ; from += 1000) {
            const { data, error } = await supabase.from("gcd_issues").select("gcd_id,series_gcd_id,issue_number,key_date")
              .in("series_gcd_id", idChunk).or(filter).is("variant_of_gcd_id", null)
              .order("gcd_id").range(from, from + 999);
            if (error) throw new Error(`Could not read issues: ${error.message}`);
            for (const issue of data ?? []) {
              const id = Number(issue.series_gcd_id);
              if (!issuesBySeries.has(id)) issuesBySeries.set(id, []);
              if (!issuesBySeries.get(id).some((known) => known.gcd_id === issue.gcd_id)) issuesBySeries.get(id).push(issue);
            }
            if ((data?.length ?? 0) < 1000) break;
          }
        }
      }
    }
  };
  await fetchIssues(rows.map((_, index) => index));

  // A row its own title can't place (no series by that name, or none with
  // its issue number) gets the giveaway route, then those series' issues.
  const holds = (index) => [...poolFor[index], ...aliasPoolFor[index]]
    .some((series) => matchIssue(issuesBySeries.get(Number(series.gcd_id)), importIssueNumber(rows[index].issue)));
  const unplaced = rows.map((_, index) => index).filter((index) => {
    const row = rows[index];
    if (row.series_gcd_id || !String(row.series ?? "").trim()) return false;
    return importIssueNumber(row.issue) ? !holds(index) : !poolFor[index].length && !aliasPoolFor[index].length;
  });
  if (unplaced.length) {
    const fallback = await lookupFallbackSeries(supabase, [...new Set(unplaced.map((index) => String(rows[index].series).trim()))]);
    const added = unplaced.filter((index) => fallback.get(String(rows[index].series).trim())?.length);
    for (const index of added) aliasPoolFor[index] = uniqueSeries([...aliasPoolFor[index], ...fallback.get(String(rows[index].series).trim())]);
    await fetchIssues(added);
  }

  // Rows with no issue number can only be one-book series: fetch that one
  // issue for each candidate series that has a single issue.
  const oneBookIds = [...new Set(rows.flatMap((row, index) => (importIssueNumber(row.issue) ? []
    : [...poolFor[index], ...aliasPoolFor[index]].filter((series) => Number(series.issue_count_cached) === 1).map((series) => Number(series.gcd_id)))))];
  const oneBookIssue = new Map();
  for (let start = 0; start < oneBookIds.length; start += 200) {
    const { data, error } = await supabase.from("gcd_issues").select("gcd_id,series_gcd_id,issue_number,key_date")
      .in("series_gcd_id", oneBookIds.slice(start, start + 200)).is("variant_of_gcd_id", null).order("gcd_id").range(0, 999);
    if (error) throw new Error(`Could not read issues: ${error.message}`);
    const bySeries = new Map();
    for (const issue of data ?? []) bySeries.set(Number(issue.series_gcd_id), [...(bySeries.get(Number(issue.series_gcd_id)) ?? []), issue]);
    for (const [id, issues] of bySeries) if (issues.length === 1) oneBookIssue.set(id, issues[0]);
  }

  // Formats participate in matching, so load them before narrowing. Only
  // rows with competing series need this extra catalog data.
  const formats = new Map();
  const formatIds = [...new Set(poolFor.flatMap((pool, index) => {
    const combined = [...pool, ...aliasPoolFor[index]];
    return combined.length > 1 ? combined.map((series) => Number(series.gcd_id)) : [];
  }))];
  for (let start = 0; start < formatIds.length; start += 200) {
    const { data, error } = await supabase.from("gcd_series").select("gcd_id,publishing_format,binding,publication_type")
      .in("gcd_id", formatIds.slice(start, start + 200));
    if (error) { console.error("import resolve: series formats skipped", error); break; }
    for (const format of data ?? []) formats.set(Number(format.gcd_id), format);
  }

  const pickedSeries = [];
  const pickOrMatch = (row, title, holders, issueText) => {
    const narrowed = narrowHolders(holders.map((holder) => ({ ...holder, format: seriesFormatLabel(formats.get(Number(holder.series.gcd_id))) })), { issueYear: row.issue_year, publisher: row.publisher });
    if (narrowed.length === 1) {
      const [{ series, issue }] = narrowed;
      return { i: row.i, result: "matched", gcd_issue_id: issue.gcd_id, series_gcd_id: series.gcd_id, label: issueText == null ? oneBookLabel(series, issue) : label(series, issueText) };
    }
    const choices = narrowed.map((holder) => holder.series).sort((a, b) => (a.year_start_cached ?? 9999) - (b.year_start_cached ?? 9999));
    pickedSeries.push(...choices);
    return { i: row.i, result: "pick", reason: issueText == null ? `${choices.length} books are called “${title}.”` : `${choices.length} volumes of “${title}” have issue #${shownNumber(issueText)}.`, choices };
  };

  // US editions only, unless the collector picked the volume: a blank
  // "Maus (1986)" otherwise landed on a Norwegian printing, and a German run
  // of Sin City shouldn't stop the Dark Horse book.
  const resolveOneBook = (row, index, title) => {
    const named = uniqueSeries([...poolFor[index], ...aliasPoolFor[index]]);
    if (!named.length) return { i: row.i, result: "not_found", reason: `We could not find “${title}” in the catalog.` };
    const all = row.series_gcd_id ? named : named.filter((series) => series.us_market === true);
    const year = Number(row.series_year || row.issue_year) || null;
    const longRun = all.some((series) => Number(series.issue_count_cached) > 1
      && (!year || (Number(series.year_start_cached ?? 0) - 1 <= year && year <= Number(series.year_end_cached ?? 9999) + 1)));
    const noNumber = { i: row.i, result: "not_found", reason: `No issue number given, and “${title}” has more than one issue.` };
    if (longRun) return noNumber;
    let books = all.filter((series) => oneBookIssue.has(Number(series.gcd_id)))
      .map((series) => ({ series, issue: oneBookIssue.get(Number(series.gcd_id)) }));
    if (year) books = books.filter(({ series, issue }) => [series.year_start_cached, yearOf(issue.key_date)].some((y) => Number(y) && Math.abs(Number(y) - year) <= 1));
    if (!books.length) return noNumber;
    return pickOrMatch(row, title, books, null);
  };

  const results = rows.map((row, index) => {
    const title = String(row.series ?? "").trim();
    const issueNumber = importIssueNumber(row.issue);
    if (!title) return { i: row.i, result: "not_found", reason: "Series and issue number are required." };
    if (!issueNumber) return resolveOneBook(row, index, title);
    const pool = poolFor[index];
    if (!pool.length && !aliasPoolFor[index].length) return { i: row.i, result: "not_found", reason: `We could not find “${title}” in the catalog.` };

    if (row.series_year && !row.series_gcd_id) {
      const decision = chooseSeries(pool, { releaseYear: row.series_year, publisher: row.publisher });
      if (decision.status === "matched") {
        const issue = matchIssue(issuesBySeries.get(Number(decision.series.gcd_id)), issueNumber);
        return issue
          ? { i: row.i, result: "matched", gcd_issue_id: issue.gcd_id, series_gcd_id: decision.series.gcd_id, label: label(decision.series, issueNumber) }
          : { i: row.i, result: "not_found", reason: `Found ${label(decision.series, "").slice(0, -2)}, but not issue #${shownNumber(issueNumber)}.` };
      }
    }

    let holders = pool.map((series) => ({ series, issue: matchIssue(issuesBySeries.get(Number(series.gcd_id)), issueNumber) }))
      .filter((holder) => holder.issue);
    if (!holders.length) holders = aliasPoolFor[index].map((series) => ({ series, issue: matchIssue(issuesBySeries.get(Number(series.gcd_id)), issueNumber) }))
      .filter((holder) => holder.issue);
    if (!holders.length) return { i: row.i, result: "not_found", reason: `Found “${(pool[0] ?? aliasPoolFor[index][0]).title},” but not issue #${shownNumber(issueNumber)}.` };
    return pickOrMatch(row, title, holders, issueNumber);
  });

  // Volumes that share a title and year (Saga's comic and its trade
  // paperbacks) only differ by format, so the pick list names it.
  const pickedIds = [...new Set(pickedSeries.map((series) => Number(series.gcd_id)))];
  for (let start = 0; start < pickedIds.length; start += 200) {
    const { data, error } = await supabase.from("gcd_series").select("gcd_id,publishing_format,binding,publication_type")
      .in("gcd_id", pickedIds.slice(start, start + 200));
    if (error) { console.error("import resolve: series formats skipped", error); break; }
    for (const row of data ?? []) formats.set(Number(row.gcd_id), row);
  }
  for (const result of results) {
    if (!result.choices) continue;
    result.candidates = result.choices.map((series) => candidate(series, formats));
    delete result.choices;
  }
  return results;
}
