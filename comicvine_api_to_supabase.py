# Updated 2026-11-01: GCD series resolution tries title forms both with and
# without a leading "The". ComicVine's "The Punisher" otherwise failed to
# find GCD's "Punisher" (2026, gcd 234204) for new-release covers #8 and #9.
import argparse
import csv
import io
import json
import os
import re
import sys
import time
from contextlib import redirect_stdout
from datetime import datetime, timedelta, timezone
from pathlib import Path

import requests
from dotenv import load_dotenv

load_dotenv(".env.local")

# Windows console defaults to cp1252, which crashes on any character outside
# Latin-1 (mojibake from prior bad ingests, em-dashes, smart quotes, accented
# publisher names). Force stdout/stderr to UTF-8 so the script never dies just
# because it tried to print a weird character.
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

print("ENV LOADED:", os.path.exists(".env.local"))
print("CV KEY PRESENT:", bool(os.getenv("COMICVINE_API_KEY")))

COMICVINE_API_KEY = os.getenv("COMICVINE_API_KEY")
if not COMICVINE_API_KEY:
    raise RuntimeError("COMICVINE_API_KEY missing from environment or .env.local")

SUPABASE_URL = os.environ["SUPABASE_URL"].rstrip("/")
SUPABASE_SERVICE_ROLE_KEY = os.environ["SUPABASE_SERVICE_ROLE_KEY"]
SUPABASE_BUCKET = os.environ.get("SUPABASE_BUCKET", "canonical-covers")
SUPABASE_TABLE = os.environ.get("SUPABASE_TABLE", "canonical_covers")

BASE_API = "https://comicvine.gamespot.com/api"
OUT_DIR = Path("comicvine_api_output")
CSV_PATH = OUT_DIR / "issues_uploaded.csv"

HEADERS = {
    "User-Agent": "ComixCatalog/1.0",
    "Accept": "application/json",
}


def _safe_error(error: Exception) -> str:
    """Prevent API credentials embedded in failed request URLs from reaching logs."""
    return re.sub(r"([?&]api_key=)[^&\s]+", r"\1[REDACTED]", str(error))


# ── Rate-limit budgeting ─────────────────────────────────────────────────
# ComicVine free-tier is 200 requests/resource/hour. Each volume costs at
# minimum 1 search + 1 detail + N issue pages. To stay safely under the
# rolling 200/hour window we:
#   1. Sleep ~VOL_SLEEP_SECONDS BETWEEN volumes (defaults 1.0s, ~60 vol/min).
#   2. Track total search/volume requests in REQUEST_BUDGET.
#   3. Exit cleanly when REQUEST_BUDGET is exhausted, BEFORE the next 420.
#   4. On HTTP 420, back off and retry (15/30/60/120s) — a 420 is usually a
#      velocity blip, not a spent budget. Only raise RateLimited if every
#      retry still 420s, in which case the outer loop bails cleanly.
class RateLimited(Exception):
    """Raised when ComicVine returns HTTP 420 Enhance Your Calm."""


REQUEST_COUNTER = {"search": 0, "volume": 0, "issues": 0}

TARGET_VOLUMES = [
    # --- Marvel: Bronze/Modern Keys & Popular Runs ---
    # When a name matches multiple ComicVine volumes (e.g. "X-Men Annual"
    # exists for 1970, 1992, 1995, 2000, 2007, 2018…), prefer setting
    # `volume_id` directly from the ComicVine URL — e.g.
    # https://comicvine.gamespot.com/x-men-annual/4050-22988/ → volume_id=22988.
    # This bypasses the name+year search and removes ambiguity.
    
]

LIMIT_TEST = None  # set to None for full run


def parse_cli() -> argparse.Namespace:
    p = argparse.ArgumentParser(
        description="Ingest ComicVine cover art into Supabase canonical_covers."
    )
    p.add_argument(
        "--targets",
        type=str,
        default=None,
        help=(
            "Path to a JSON file with a list of {name, publisher, year} entries. "
            "When omitted, falls back to the hardcoded TARGET_VOLUMES list."
        ),
    )
    p.add_argument(
        "--needs-volume-id-out",
        type=str,
        default="needs_volume_id.json",
        help=(
            "Path to a JSON file where targets that couldn't be auto-resolved "
            "(ambiguous match or publisher mismatch) are recorded, along with "
            "the candidate ComicVine volume IDs to choose from. Merges with any "
            "existing file (dedup by name+year) so runs accumulate. Resolve "
            "later by re-running with --volume-id."
        ),
    )
    p.add_argument(
        "--done-file",
        type=str,
        default=".ingest-done.json",
        help=(
            "Ledger of targets already fully processed (resolved + ingested). "
            "Targets in here are skipped BEFORE a search call is spent, so each "
            "re-run walks down the list instead of re-grinding the top. Updated "
            "as the run progresses (survives Ctrl-C). Delete it (or use "
            "--ignore-done) to force a full re-sweep."
        ),
    )
    p.add_argument(
        "--ignore-done",
        action="store_true",
        help="Ignore the --done-file ledger this run (re-process every target).",
    )
    p.add_argument(
        "--ignore-backoff",
        action="store_true",
        help=(
            "Ignore the retry-backoff windows recorded in the "
            "--needs-volume-id-out backlog and re-attempt every unresolved "
            "target this run, however recently it last failed."
        ),
    )
    p.add_argument(
        "--done-ttl-days",
        type=int,
        default=DONE_TTL_DAYS,
        help=(
            "Days a done-ledger entry stays valid before it's rechecked again. "
            "Keeps ongoing/currently-publishing series (new issues every month) "
            "from being permanently frozen out the first time they finish a "
            "clean pass. Finished series just get a cheap no-op recheck."
        ),
    )
    p.add_argument(
        "--skip-existing",
        action="store_true",
        help=(
            "Before processing each volume, fetch already-uploaded covers from "
            "canonical_covers and skip issues whose storage_path is already set. "
            "Re-run is then ~free for fully-covered volumes."
        ),
    )
    p.add_argument(
        "--missing-only",
        action="store_true",
        help=(
            "With --skip-existing, pass over issues that already have a cover "
            "instead of re-upserting them and re-downloading their variants. "
            "2000 AD (2,504 issues) spent the manual lane's whole 15 minutes "
            "on that every hour and never finished (2026-10-24)."
        ),
    )
    p.add_argument(
        "--limit",
        type=int,
        default=None,
        help="Optional cap on issues per volume (debug only).",
    )
    p.add_argument(
        "--dry-run",
        action="store_true",
        help="Resolve and print matches without uploading images or writing database rows.",
    )
    p.add_argument(
        "--volume-id",
        type=str,
        default=None,
        help=(
            "Ingest a single ComicVine volume by ID. Accepts a raw integer "
            "(e.g. 22995) or a full ComicVine URL "
            "(e.g. https://comicvine.gamespot.com/x-men/4050-22995/). "
            "Bypasses TARGET_VOLUMES and --targets."
        ),
    )
    p.add_argument(
        "--yes",
        "-y",
        action="store_true",
        help=(
            "Skip the y/N confirmation prompt that runs before --volume-id "
            "ingestion. Use only when you're certain the volume ID is correct."
        ),
    )
    p.add_argument(
        "--expect-publisher",
        type=str,
        default=None,
        help=(
            "Optional safety check for --volume-id: refuse to proceed unless "
            "the resolved volume's publisher matches this name (loose match — "
            "'Marvel' matches 'Marvel Comics'). Prevents Donald-Duck-shaped "
            "accidents."
        ),
    )
    p.add_argument(
        "--max-search-calls",
        type=int,
        default=180,
        help=(
            "Hard cap on ComicVine search+volume requests per run. ComicVine's "
            "free tier limits 200/hour; default 180 leaves headroom for the "
            "rolling window. Exits cleanly when hit so the next run resumes "
            "with --skip-existing."
        ),
    )
    p.add_argument(
        "--max-issue-calls",
        type=int,
        default=None,
        help=(
            "Optional cap on ComicVine issues/ requests per run. issues/ has "
            "its own hourly limit (~200), separate from search+volume. Exits "
            "cleanly when hit."
        ),
    )
    p.add_argument(
        "--vol-sleep",
        type=float,
        default=1.0,
        help=(
            "Seconds to sleep between volumes. Adds to the existing 0.5s "
            "between issues. Default 1.0 keeps us under the rolling rate cap."
        ),
    )
    p.add_argument(
        "--newest-first",
        action="store_true",
        help=(
            "Process the --targets list from the end. The gap probe appends new "
            "releases to the end of gap-manual.json, so without this they wait "
            "behind every older unresolved entry (2026-10-03)."
        ),
    )
    p.add_argument(
        "--max-minutes",
        type=float,
        default=None,
        help=(
            "Stop starting new targets after this many minutes and exit cleanly. "
            "A shell timeout kills the run before it writes the needs-volume-id "
            "ledger and its summary; a 2026-10-26 local batch with ~300 uploads "
            "ran past its 45-minute timeout that way."
        ),
    )
    p.add_argument(
        "--max-variant-images-per-issue",
        type=int,
        default=10,
        help="Maximum associated ComicVine images to capture per issue (default: 10).",
    )
    return p.parse_args()


def parse_volume_id(value: str) -> int | None:
    """Accept either a raw integer or a ComicVine URL/slug like
    'https://comicvine.gamespot.com/x-men/4050-22995/' → 22995."""
    if not value:
        return None
    s = str(value).strip()
    if s.isdigit():
        return int(s)
    m = re.search(r"4050-(\d+)", s)
    if m:
        return int(m.group(1))
    m = re.search(r"\b(\d{3,})\b", s)
    if m:
        return int(m.group(1))
    return None


def load_targets_from_file(path: str) -> list[dict]:
    """Read a JSON list of target volumes. Each entry needs 'name'; year and
    publisher are optional but strongly recommended for disambiguation."""
    p = Path(path)
    if not p.exists():
        print(f"--targets file not found: {path}", file=sys.stderr)
        sys.exit(2)
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:
        print(f"--targets file is not valid JSON: {e}", file=sys.stderr)
        sys.exit(2)
    if not isinstance(data, list):
        print("--targets JSON must be a list of objects.", file=sys.stderr)
        sys.exit(2)
    cleaned = []
    seen: set[tuple] = set()
    for entry in data:
        if not isinstance(entry, dict) or not entry.get("name"):
            continue
        # Duplicate entries each spent a search call per run (gap-manual.json
        # had several titles twice, 2026-10-03); keep the first.
        key = (str(entry["name"]).strip().lower(), entry.get("publisher"), entry.get("year"), entry.get("volume_id"))
        if key in seen:
            continue
        seen.add(key)
        cleaned.append(
            {
                "name": entry["name"],
                "publisher": entry.get("publisher"),
                "year": entry.get("year"),
                "volume_id": entry.get("volume_id"),
                # gap-new-releases.json knows the GCD series it came from.
                "series_gcd_id": entry.get("series_gcd_id"),
                # gap-new-releases.json lists the issue numbers still missing.
                "missing": entry.get("missing"),
            }
        )
    return cleaned


def fetch_existing_storage_paths(comicvine_volume_id: int) -> set[str]:
    """Return the set of issue_number values already uploaded for this volume.
    Used by --skip-existing to avoid re-downloading covers we already have."""
    if not comicvine_volume_id:
        return set()
    url = f"{SUPABASE_URL}/rest/v1/{SUPABASE_TABLE}"
    headers = {
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
    }
    seen: set[str] = set()
    offset = 0
    page = 1000
    while True:
        resp = requests.get(
            url,
            headers=headers,
            params={
                "select": "issue_number,storage_path",
                "comicvine_volume_id": f"eq.{comicvine_volume_id}",
                "storage_path": "not.is.null",
                "limit": page,
                "offset": offset,
            },
            timeout=60,
        )
        if resp.status_code != 200:
            print(f"  warning: existing-cover fetch returned {resp.status_code}; continuing without skip")
            return set()
        batch = resp.json()
        for r in batch:
            issue_num = r.get("issue_number")
            if issue_num is not None:
                seen.add(str(issue_num).strip().lower())
        if len(batch) < page:
            break
        offset += page
    return seen


def slugify(value: str) -> str:
    value = (value or "").strip().lower()
    value = re.sub(r"[^a-z0-9]+", "-", value)
    value = re.sub(r"-+", "-", value).strip("-")
    return value or "item"


def cv_get(endpoint: str, params: dict) -> dict:
    # Count by endpoint family for budgeting. Issue-list pages are 100 issues
    # at a time so they're cheap relative to search/volume — but they still
    # count against the rolling 200/hour limit and we track them too.
    if endpoint.startswith("search"):
        REQUEST_COUNTER["search"] += 1
    elif endpoint.startswith("volume"):
        REQUEST_COUNTER["volume"] += 1
    elif endpoint.startswith("issues"):
        REQUEST_COUNTER["issues"] += 1

    full_params = {
        "api_key": COMICVINE_API_KEY,
        "format": "json",
        **params,
    }

    # ComicVine's HTTP 420 "Enhance Your Calm" is usually a VELOCITY signal
    # (requests too close together, or their backend being moody) — it clears
    # after a short pause and can fire even on a fresh hourly window. So a 420
    # is NOT proof the budget is spent. Back off and retry a few times; only if
    # every spaced retry still 420s do we treat it as a genuine cap and raise
    # RateLimited so the outer loop bails. This is what stops a single stray
    # 420 from aborting an otherwise-healthy run at call #22.
    backoffs = [15, 30, 60, 120]  # seconds between retries; len = max retries
    attempt = 0
    while True:
        resp = requests.get(
            f"{BASE_API}/{endpoint}",
            params=full_params,
            headers=HEADERS,
            timeout=60,
        )
        if resp.status_code != 420:
            break
        if attempt >= len(backoffs):
            raise RateLimited(
                f"ComicVine returned 420 (rate-limited) and stayed limited "
                f"through {len(backoffs)} backoff retries — window looks "
                f"genuinely exhausted. Calls so far: "
                f"search={REQUEST_COUNTER['search']}, "
                f"volume={REQUEST_COUNTER['volume']}, issues={REQUEST_COUNTER['issues']}."
            )
        wait = backoffs[attempt]
        attempt += 1
        print(
            f"  ⏳ ComicVine 420 (attempt {attempt}/{len(backoffs)}); "
            f"backing off {wait}s then retrying…"
        )
        time.sleep(wait)

    resp.raise_for_status()
    data = resp.json()
    if data.get("status_code") != 1:
        raise RuntimeError(f"Comic Vine API error: {data.get('error')}")
    return data


def _start_year_of(vol: dict) -> int | None:
    try:
        return int(vol.get("start_year") or 0) or None
    except (TypeError, ValueError):
        return None


def _norm_publisher(value: str | None) -> str:
    """Loose publisher comparison — strips suffixes like 'Comics',
    'Entertainment', 'Inc.', and non-alphanumerics. Lets 'Marvel Comics' match
    'Marvel', 'DC Comics' match 'DC', etc.

    'Media'/'Publications'/'Productions'/'Studios' were added after an Aug
    2026 audit of needs_volume_id.json showed 'VIZ Media' vs CV's 'Viz',
    'Fawcett Comics' vs CV's 'Fawcett Publications', 'Top Cow Comics' vs CV's
    'Top Cow Productions', and 'Mirage Studios' vs CV's 'Mirage' silently
    failing the publisher gate — same company, just a different generic
    corporate-form word. These are safe to strip because they're generic
    English words, not company-identifying — unlike e.g. aliasing 'Marvel' to
    'Marvel UK', which would swallow a genuinely different regional licensee."""
    if not value:
        return ""
    s = value.strip().lower()
    s = re.sub(
        r"\b(comics|entertainment|publishing|publications|productions|studios|media|inc\.?|llc|ltd|company|co\.?)\b",
        "",
        s,
    )
    s = re.sub(r"[^a-z0-9]+", "", s)
    return s


# Same real-world publisher, catalogued by ComicVine under a different era's
# masthead — verified against actual collisions in needs_volume_id.json
# (Aug 2026 audit), NOT a general fuzzy/prefix match. Deliberately exact-set
# membership only: a prefix check on "marvel" would wrongly swallow "Marvel
# UK/Panini UK" (a real, frequent collision in the same audit) — a genuinely
# different regional licensee whose issues don't correspond 1:1 to the US
# run. Every pair below was individually confirmed to be the same publisher,
# not a same-named-but-different reprint house.
PUBLISHER_ALIASES: tuple[frozenset[str], ...] = (
    frozenset({"goldkey", "western"}),  # Gold Key was Western Publishing's own imprint.
    frozenset({"wildstorm", "dc"}),  # WildStorm was a DC imprint 1999-2010.
    frozenset({"wildstorm", "image"}),  # WildStorm was founded within Image 1992-1998, pre-DC.
    frozenset({"valiant", "valiantacclaim", "dmgvaliant"}),  # Same line under different owners/eras.
    frozenset({"aspen", "aspenmlt"}),  # Aspen Comics is published by Aspen MLT, Inc.
    # Eternity and Aircel were Malibu imprints; ComicVine files many Malibu
    # books under them (Robotech: Firewalkers, 2026-10-25).
    frozenset({"malibu", "eternity", "aircel"}),
    # ComicVine files Udon under the bare masthead "UDON" (normalizes to
    # "udon"); our own data says "Udon Entertainment Corp.", which normalizes
    # to "udoncorp" because _norm_publisher strips the generic "entertainment"
    # but not "corp". Added 2026-09-19 after the Udon / Street Fighter targets
    # queued in September produced 23 targets that could never resolve, e.g.
    # "no ComicVine volume named 'Street Fighter Swimsuit Special' with
    # publisher 'Udon Entertainment Corp.'; observed publishers: ['UDON']".
    frozenset({"udon", "udoncorp"}),
)


def _publisher_aliases_match(target: str, candidate: str) -> bool:
    return any(target in group and candidate in group for group in PUBLISHER_ALIASES)


def _norm_title(value: str | None) -> str:
    """Loose title comparison so a GCD title matches its ComicVine volume even
    when punctuation, spacing, or typography differs.

    History:
    - First version only stripped a leading 'the' and collapsed whitespace.
      That fixed GCD 'Flash' vs CV 'The Flash' but missed everything else.
    - Real-world failures observed:
        'Batman / Superman: Authority Special' (us) vs 'Batman/Superman: …' (CV)
        'Locke & Key' (us) vs 'Locke and Key' (CV)
        smart quotes vs straight, em-dashes vs hyphens, colons absent in one
    - So now we normalize aggressively: lowercase, strip leading 'the', map
      common typography to ASCII, expand '&' → 'and', then treat every
      non-alphanumeric run as a single space.

    The publisher gate (line ~528) and year disambiguation downstream still
    guard against the wrong volume slipping through under a looser title match.
    """
    s = (value or "").strip().lower()
    if s.startswith("the "):
        s = s[4:]
    # A subtitle's leading "the" is just as optional (2026-10-03): GCD
    # "True Believers: Infinity War" is ComicVine's "True Believers: The
    # Infinity War", and the title gate rejected it as no_title_match.
    s = re.sub(r"([:/-])\s*the\s+", r"\1 ", s)
    # Map common typography → ASCII before nuking punctuation. Order matters:
    # '&' must expand to 'and' before we strip it.
    s = s.replace("&", " and ")
    s = re.sub(r"[‘’‚‛`]", "'", s)
    s = re.sub(r"[“”„‟]", '"', s)
    s = re.sub(r"[—–―]", "-", s)
    # Every run of non-alphanumeric → single space. This collapses
    # "Batman / Superman" and "Batman/Superman" to the same string and
    # makes ":" optional in subtitles.
    s = re.sub(r"[^a-z0-9]+", " ", s)
    return re.sub(r"\s+", " ", s).strip()


# --- Done-ledger: which targets we've already fully processed ---------------
# --skip-existing skips re-UPLOADING covers, but the target still costs a SEARCH
# call every run, so re-runs re-grind the top of the list and never reach the
# bottom. This ledger records targets we've already handled and lets the loop
# skip them BEFORE searching, so successive runs sweep down the list.
def _done_key(target: dict) -> str:
    return f"{target.get('name')}{target.get('publisher')}{target.get('year')}"


# Stored as {key: iso_timestamp_processed}, not a bare set. A finished 1994
# series can stay "done" forever, but an ongoing monthly book (Absolute
# Batman, etc.) publishes new issues every month -- marking it done with no
# expiry would hide it from every future run the moment it first finishes a
# clean pass, silently freezing it at whatever issue count it had that day.
# DONE_TTL_DAYS expires an entry so ongoing series get periodically rechecked
# instead. Cost of rechecking a truly-finished series is ~1 API call
# (--skip-existing makes its issue loop free) -- cheap insurance.
DONE_TTL_DAYS = 30
ACTIVE_DONE_TTL_DAYS = 7
ACTIVE_RELEASE_DAYS = 60


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _load_done(path: str) -> dict:
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8"))
    except Exception:
        return {}
    if isinstance(raw, list):
        # Pre-TTL ledger format: a bare list of keys with no timestamps.
        # Treat everything as freshly-done rather than already-expired -- the
        # TTL is for periodic rechecking going forward, not for undoing the
        # sweep progress this ledger already represents on upgrade.
        now = _now_iso()
        return {key: now for key in raw}
    return raw if isinstance(raw, dict) else {}


def _save_done(path: str, done: dict) -> None:
    # Atomic write so a Ctrl-C mid-write can't corrupt the ledger.
    tmp = f"{path}.tmp"
    Path(tmp).write_text(
        json.dumps(dict(sorted(done.items())), ensure_ascii=False), encoding="utf-8"
    )
    os.replace(tmp, path)


def _done_mark_blockers(attempts: int, successes: int, already_covered: int):
    """Reasons a finished volume must NOT be written to the done-ledger.

    Returns (fully_stuck, nothing_to_do). Either being true means the run
    produced no coverage for this target, so recording it as done would skip
    it for free on every future run — silently, with no trace anywhere.

    Extracted from the main loop so the truth table can be tested directly;
    the "attempted nothing at all" case shipped undetected precisely because
    it only existed as an inline boolean nobody could exercise. See
    test_done_ledger.py.

    The only legitimate way to reach the end having attempted nothing is that
    every issue was already covered by a prior run, which is exactly what a
    non-empty already_covered means.
    """
    fully_stuck = attempts > 0 and successes == 0
    nothing_to_do = attempts == 0 and already_covered == 0
    return fully_stuck, nothing_to_do


def _is_done_fresh(done: dict, key: str, ttl_days: int) -> bool:
    entry = done.get(key)
    if not entry:
        return False
    stamp = entry.get("processed_at") if isinstance(entry, dict) else entry
    latest_release = entry.get("latest_release_date") if isinstance(entry, dict) else None
    try:
        processed = datetime.fromisoformat(stamp)
        released = datetime.fromisoformat(latest_release) if latest_release else None
    except (TypeError, ValueError):
        return False
    if processed.tzinfo is None:
        processed = processed.replace(tzinfo=timezone.utc)
    now = datetime.now(timezone.utc)
    if released and released.tzinfo is None:
        released = released.replace(tzinfo=timezone.utc)
    effective_ttl = (
        ACTIVE_DONE_TTL_DAYS
        if released and now - released <= timedelta(days=ACTIVE_RELEASE_DAYS)
        else ttl_days
    )
    return now - processed < timedelta(days=effective_ttl)


def _done_entry(issues: list[dict]) -> dict:
    dates = [
        str(value)[:10]
        for issue in issues
        for value in (issue.get("cover_date"), issue.get("store_date"))
        if value
    ]
    return {
        "processed_at": _now_iso(),
        "latest_release_date": max(dates) if dates else None,
    }


# Targets we refused to auto-resolve: the ComicVine match was ambiguous
# (multiple volumes), the publisher didn't line up, or the title matched
# NOTHING on ComicVine at all (reason "no_title_match", candidates: []).
# All three need a human (or a smarter matcher later) to look at them, so
# instead of letting them scroll past in the terminal we record them —
# with whatever candidate volume IDs exist to pick from, which is an empty
# list for the zero-match case — and flush to a file at the end of the run.
NEEDS_VOLUME_ID: list[dict] = []


# --- Retry backoff for targets that can't be resolved ----------------------
# The failures above are deliberately NOT written to the done-ledger, so they
# stay retryable. Without a cooldown that backfires badly: an unresolvable
# target sits permanently at the head of the not-yet-done queue and gets
# re-searched EVERY run, burning the whole per-lane --max-search-calls budget
# before a single resolvable target is reached. That is exactly what killed the
# hourly pipeline for ~26 hours on 2026-09-19 -- three consecutive runs
# reported "search=30 volume=0 issues=0" against a byte-identical set of
# failures, and zero covers landed in canonical_covers for a full day.
#
# So each backlog record now also carries attempts / last_attempt_at /
# retry_after, and the main loop skips a target still inside its cooldown
# window BEFORE spending a search call -- the same place, and for the same
# reason, as the done-ledger skip. Nothing is lost: the target stays in
# needs_volume_id.json and comes back for another attempt once the window
# expires. The record's existing fields (name/publisher/year/reason/candidates)
# are untouched, so scripts/resolveNeedsVolumeIdBacklog.js still reads the file
# exactly as before -- it filters on `candidates.length === 1` and carries
# whole records through, so the extra keys ride along harmlessly.
BACKLOG_BACKOFF_DAYS: tuple[int, ...] = (1, 3, 7, 14, 30)

# The backlog, loaded once at startup and keyed by (name, publisher, year) --
# the same identity resolveNeedsVolumeIdBacklog.js keys on. This is the only
# in-memory copy for the run; write_needs_volume_id() flushes it back out.
NEEDS_VOLUME_ID_PRIOR: dict[tuple, dict] = {}

# Targets that DID resolve this run. Dropped from the backlog on write, so a
# target fixed by a new publisher alias, a pinned volume id, or a matcher
# improvement stops dragging stale cooldown state around forever.
RESOLVED_THIS_RUN: set[tuple] = set()


def _backlog_key(name, publisher, year) -> tuple:
    return (name, publisher, year)


def _retry_after_iso(attempts: int) -> str:
    """Escalating cooldown: 1 day after the first failure, then 3, 7, 14 and 30
    days, capped there. A target that keeps failing then costs one search call
    a month instead of one an hour, while still being retried forever -- which
    is the whole difference between this and the old "mark it done and lose it
    forever" bug this file already fixed once."""
    idx = min(max(attempts, 1), len(BACKLOG_BACKOFF_DAYS)) - 1
    return (
        datetime.now(timezone.utc) + timedelta(days=BACKLOG_BACKOFF_DAYS[idx])
    ).isoformat()


def load_needs_volume_id_prior(path: str) -> int:
    """Read the backlog into NEEDS_VOLUME_ID_PRIOR. Records written before
    backoff existed have no retry_after; they get bootstrapped to attempts=1
    (their presence in this file IS the record of a prior failed attempt), so
    the first run after this ships already skips them instead of paying for one
    more full round of the identical failures. Returns how many were
    bootstrapped."""
    NEEDS_VOLUME_ID_PRIOR.clear()
    try:
        raw = json.loads(Path(path).read_text(encoding="utf-8")) or []
    except Exception:
        return 0
    if not isinstance(raw, list):
        return 0
    bootstrapped = 0
    for rec in raw:
        if not isinstance(rec, dict):
            continue
        if not rec.get("retry_after"):
            rec["attempts"] = int(rec.get("attempts") or 1)
            rec["retry_after"] = _retry_after_iso(rec["attempts"])
            bootstrapped += 1
        NEEDS_VOLUME_ID_PRIOR[
            _backlog_key(rec.get("name"), rec.get("publisher"), rec.get("year"))
        ] = rec
    return bootstrapped


# Failures recorded before the search hydration fix (see
# _hydrate_search_volumes) were decided on publisher-less, zero-count search
# results, so their cooldowns are void. Records written since carry
# search_hydrated and back off normally.
def _failed_on_blank_search(rec: dict) -> bool:
    if rec.get("search_hydrated"):
        return False
    reason = str(rec.get("reason") or "")
    candidates = rec.get("candidates") or []
    if reason == "publisher_mismatch":
        return bool(candidates) and all(not c.get("publisher") for c in candidates)
    return reason.startswith("multiple_")


def _is_backing_off(key: tuple) -> bool:
    rec = NEEDS_VOLUME_ID_PRIOR.get(key)
    if not rec:
        return False
    if _failed_on_blank_search(rec):
        return False
    stamp = rec.get("retry_after")
    if not stamp:
        return False
    try:
        retry_after = datetime.fromisoformat(stamp)
    except (TypeError, ValueError):
        return False
    if retry_after.tzinfo is None:
        retry_after = retry_after.replace(tzinfo=timezone.utc)
    return datetime.now(timezone.utc) < retry_after


def _slim_candidate(v: dict) -> dict:
    return {
        "id": v.get("id"),
        "name": v.get("name"),
        "publisher": (v.get("publisher") or {}).get("name"),
        "start_year": _start_year_of(v),
    }


def _record_needs_volume_id(name, publisher, year, reason, candidates):
    # Carry the attempt count forward from the previous record so the cooldown
    # escalates (1 -> 3 -> 7 -> 14 -> 30 days) instead of resetting to one day
    # every time the same target fails again.
    prior = NEEDS_VOLUME_ID_PRIOR.get(_backlog_key(name, publisher, year)) or {}
    # A failure decided on blank search results says nothing about the
    # target, so its escalation starts over.
    prior_attempts = 0 if _failed_on_blank_search(prior) else int(prior.get("attempts") or 0)
    attempts = prior_attempts + 1
    NEEDS_VOLUME_ID.append(
        {
            "name": name,
            "publisher": publisher,
            "year": year,
            "reason": reason,
            "candidates": [_slim_candidate(v) for v in candidates],
            "attempts": attempts,
            "last_attempt_at": _now_iso(),
            "retry_after": _retry_after_iso(attempts),
            "search_hydrated": True,
        }
    )
    # Track every recorded failure (ambiguous OR zero-match) so the caller
    # knows NOT to mark it done in the ledger. Without this, a target that
    # fails for any of these reasons gets marked done permanently — and a
    # later matcher improvement (issue-count tiebreaker, a title alias, a
    # human pinning a volume_id) can never retry it. Name kept as
    # AMBIGUOUS_THIS_RUN for git-blame continuity, but it now covers the
    # zero-title-match case too (reason "no_title_match") — see
    # _record_needs_volume_id's docstring-equivalent comment above.
    AMBIGUOUS_THIS_RUN.add((name, publisher, year))


# Set populated by _record_needs_volume_id during the run. The main loop
# consults this after find_volume returns None to decide whether the failure
# was recorded to needs_volume_id.json (don't mark done — give the next run,
# a future matcher, or a human with --volume-id a chance) or genuinely had
# nothing to record (mark done). As of the 2026-09 fix below, a true
# zero-title-match IS recorded (with candidates: []), so it no longer falls
# into the "mark done" bucket either — see find_volume()'s `if not
# name_matches` branch.
AMBIGUOUS_THIS_RUN: set[tuple] = set()


def write_needs_volume_id(path: str) -> None:
    """Merge NEEDS_VOLUME_ID into the file at `path`, dedup by (name, year),
    newest record wins. Keeps a running list across resumed runs.

    Reads the prior contents from NEEDS_VOLUME_ID_PRIOR (loaded once at
    startup) rather than re-reading the file here, so the backoff metadata
    bootstrapped onto legacy records at load time actually gets persisted.
    Targets that resolved this run are dropped."""
    fp = Path(path)
    merged: dict[tuple, dict] = {}
    dropped = 0
    for rec in list(NEEDS_VOLUME_ID_PRIOR.values()) + NEEDS_VOLUME_ID:
        key = _backlog_key(rec.get("name"), rec.get("publisher"), rec.get("year"))
        if key in RESOLVED_THIS_RUN:
            dropped += 1
            continue
        merged[(rec.get("name"), rec.get("year"))] = rec
    out = list(merged.values())
    fp.write_text(json.dumps(out, indent=2, ensure_ascii=False), encoding="utf-8")
    resolved_note = f", dropped {dropped} now-resolved" if dropped else ""
    print(
        f"\nRecorded {len(NEEDS_VOLUME_ID)} target(s) needing a manual --volume-id "
        f"this run ({len(out)} total{resolved_note}) → {path}"
    )


def _pick_by_issue_count(
    candidates: list[dict],
    name: str,
    year: int | None,
    publisher: str | None,
    near_year: bool = False,
) -> dict | None:
    """Tiebreaker for multiple same-year (or near-year) volumes: pick the
    one with the most issues.

    Rationale: when ComicVine catalogs e.g. "Spider-Boy" 2024 as multiple
    volumes — main ongoing, FCBD special, variant-cover edition — the main
    ongoing series has 10+ issues while the others have 1 each. Issue
    count is the most reliable mechanical signal for "this is the series
    you actually wanted." A 2-3× gap in issue counts is treated as a
    confident pick; a tied or near-tied count bails (returns None) so the
    user can still disambiguate manually for genuinely ambiguous cases
    like two competing ongoing runs from the same year.
    """
    annotated = []
    for v in candidates:
        n = v.get("count_of_issues")
        try:
            n = int(n) if n is not None else 0
        except (TypeError, ValueError):
            n = 0
        annotated.append((n, v))
    annotated.sort(key=lambda x: x[0], reverse=True)
    top_n = annotated[0][0]
    second_n = annotated[1][0] if len(annotated) > 1 else 0

    # Confident pick: top has clearly more issues than the runner-up.
    # Threshold = at least 2 more issues AND ≥ 2× the runner-up.
    if top_n >= second_n + 2 and (second_n == 0 or top_n >= 2 * second_n):
        chosen = annotated[0][1]
        proximity = "near" if near_year else "starting in"
        print(
            f"  ⚖ {len(candidates)} volumes match {name!r} {proximity} "
            f"{year}; picking id={chosen.get('id')} by issue count "
            f"(top={top_n}, runner-up={second_n})."
        )
        return chosen

    # Tied or near-tied issue counts — genuinely ambiguous. Surface to user.
    proximity = "near year" if near_year else "starting in"
    print(
        f"  ✗ {len(candidates)} ComicVine volumes match {name!r} {proximity} "
        f"{year}; issue counts too close to break the tie "
        f"(top={top_n}, runner-up={second_n}). Pass --volume-id."
    )
    return None


def _hydrate_search_volumes(volumes: list[dict]) -> list[dict]:
    """Fill publisher and count_of_issues on search results.

    ComicVine's search/ endpoint now returns publisher: null and
    count_of_issues: 0 for every volume (seen 2026-10-25; the volumes/ list
    endpoint still returns both). The publisher gate below then rejected
    every title-search target as "observed publishers: (none)", and the
    issue-count tiebreak saw every same-year pair as tied. Hourly runs spent
    30 searches matching nothing, and 977 targets sat in retry-backoff for
    it. One volumes/ call with an id filter refills all candidates at once,
    so a chunk of targets can share one call (_resolve_chunk).
    """
    missing = list({
        v["id"]: v for v in volumes
        if v.get("id") and (not v.get("publisher") or not v.get("count_of_issues"))
    })
    if not missing:
        return volumes
    by_id: dict = {}
    for start in range(0, len(missing), 100):
        ids = "|".join(str(i) for i in missing[start:start + 100])
        data = cv_get(
            "volumes/",
            {
                "filter": f"id:{ids}",
                "field_list": "id,name,publisher,start_year,count_of_issues,api_detail_url",
                "limit": 100,
            },
        )
        by_id.update({v.get("id"): v for v in (data.get("results") or [])})
    hydrated = []
    for v in volumes:
        full = by_id.get(v.get("id"))
        if full:
            v = {
                **v,
                "publisher": v.get("publisher") or full.get("publisher"),
                "count_of_issues": v.get("count_of_issues") or full.get("count_of_issues"),
                "start_year": v.get("start_year") or full.get("start_year"),
            }
        hydrated.append(v)
    return hydrated


def _volumes_named(name: str) -> list[dict] | None:
    """Every ComicVine volume whose name contains `name`, from the volumes/
    list endpoint, or None when that list can't stand in for a search.

    ComicVine rate-limits each endpoint separately (about 200 calls an hour
    each), and search/ was the one running out: on 2026-10-26 the hourly
    lanes plus the local backfill spent ~130 searches an hour, and every
    search also needed a volumes/ call to fill in the publisher. One name
    filter call returns the publisher and issue count directly, so a found
    title costs one volumes/ call and no search. The filter is a literal
    substring match, so a title written differently ("Locke & Key" vs
    "Locke and Key") still falls back to search. Titles with more than one
    page of matches ("Batman": 2,231) also go to search, which ranks them.
    """
    if not _name_filterable(name):
        return None
    data = cv_get(
        "volumes/",
        {
            "filter": f"name:{name}",
            "field_list": "id,name,publisher,start_year,count_of_issues,api_detail_url",
            "limit": 100,
        },
    )
    if int(data.get("number_of_total_results") or 0) > 100:
        return None
    return data.get("results") or []


def _name_filterable(name: str | None) -> bool:
    # The filter syntax splits on commas and pipes, and it takes one name
    # per call: "name:A|B" is a literal search that matches nothing.
    return bool(name) and "," not in name and "|" not in name


def _search_title_matches(name: str) -> list[dict]:
    """search/ results whose title matches exactly, not yet hydrated."""
    data = cv_get(
        "search/",
        {
            "query": name,
            "resources": "volume",
            "field_list": "id,name,publisher,start_year,count_of_issues,api_detail_url",
            "limit": 20,
        },
    )
    title = _norm_title(name)
    return [v for v in (data.get("results") or []) if _norm_title(v.get("name")) == title]


def _title_candidates(name: str, search_first: bool = False) -> tuple[list[dict], bool]:
    """Exact-title ComicVine volumes for `name`, and whether they still need
    hydrating (search results arrive without publisher or issue count).

    Name-filter first costs one volumes/ call; search first costs one
    search/ call plus a share of a hydrate call. Each endpoint has its own
    hourly limit, so _resolve_chunk alternates the two and both stay in use.
    """
    title = _norm_title(name)
    if not search_first:
        matches = [v for v in (_volumes_named(name) or []) if _norm_title(v.get("name")) == title]
        if matches:
            return matches, False
    matches = _search_title_matches(name)
    if matches or not search_first:
        return matches, True
    # Search-first missed: the name filter sees every volume containing the
    # title, not just search's top 20.
    return [v for v in (_volumes_named(name) or []) if _norm_title(v.get("name")) == title], False


# Our collected-edition titles carry a byline or a format tag that ComicVine
# leaves off ("Ms. Marvel: Beyond the Limit by Samira Ahmed", "Ms. Marvel:
# Generations GN-TPB"). Stripped, the title can also name the monthly run
# ("Captain Marvel by Kelly Thompson" -> "Captain Marvel"), so a match on the
# stripped title is only taken when the volume is a single book.
_NAME_WORD = r"(?!(?:Omnibus|Collection|Edition|Vol|Volume|Epic|Compendium|Library|Treasury|Deluxe)\b)[A-Z][\w.'-]*"
_EDITION_SUFFIX = re.compile(
    rf"(\s+by\s+{_NAME_WORD}(?:\s+{_NAME_WORD}){{0,3}}"
    r"|\s+(?:GN-TPB|TPB|HC|GN|Hardcover|Softcover))\s*$"
)


def _title_without_edition_suffix(name: str) -> str | None:
    stripped = _EDITION_SUFFIX.sub("", name or "").strip()
    return stripped if stripped and stripped != (name or "").strip() else None


def _same_book_off_by_a_year(volume: dict, target: dict) -> bool:
    """GCD dates a series by its first cover date and ComicVine by its own
    start year, so the same book is often a year apart (Nova: Richard Rider
    Omnibus 2022 vs 2023, Robins, Paper Girls: The Complete Story). On
    2026-10-25 that was 10 of 32 backfill failures. Accept a one-year gap
    when the issue counts agree; a different run under the same title has a
    different count (the Captain America 2026 one-shot is 1 issue, the 2025
    ongoing it matched is 15)."""
    try:
        gap = abs(int(_start_year_of(volume) or 0) - int(target["year"]))
        cv_count = int(volume.get("count_of_issues") or 0)
    except (TypeError, ValueError):
        return False
    if gap != 1 or cv_count <= 0:
        return False
    gcd_count = len([
        i for i in _load_gcd_issues(int(target["series_gcd_id"]))
        if not i.get("variant_of_gcd_id")
    ])
    if gcd_count <= 0 or abs(cv_count - gcd_count) > max(1, gcd_count // 5):
        return False
    # If another same-titled series from this publisher starts in the
    # volume's own year, that series is the exact match and this one is a
    # different edition (two GCD "Rorschach" series, 2021 and 2022, both
    # hit ComicVine's 2021 volume). Taking it would make them trade covers.
    try:
        resp = requests.get(
            f"{SUPABASE_URL}/rest/v1/series",
            headers={
                "apikey": SUPABASE_SERVICE_ROLE_KEY,
                "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
            },
            params={
                "select": "gcd_id,resolved_publisher_cached",
                "title": f"eq.{target.get('name')}",
                "year_start_cached": f"eq.{_start_year_of(volume)}",
                "gcd_id": f"neq.{int(target['series_gcd_id'])}",
                "limit": "20",
            },
            timeout=15,
        )
        if resp.status_code != 200:
            return False
        rivals = [
            row for row in resp.json() or []
            if _publishers_compatible(row.get("resolved_publisher_cached"), target.get("publisher"))
        ]
    except Exception:
        return False
    return not rivals


def find_volume(
    name: str,
    publisher: str | None = None,
    year: int | None = None,
    name_matches: list[dict] | None = None,
) -> dict | None:
    """Resolve a ComicVine volume by (name, publisher, year). Hard-fails when
    the publisher constraint can't be satisfied — never falls through to a
    random first-result, which is how Editorial Televisa's Spanish reprints
    silently overwrote a Marvel run.

    `name_matches` takes exact-title candidates already gathered and
    hydrated by _resolve_chunk; without it they are looked up here.

    For ambiguous cases (multiple Marvel volumes named 'Uncanny X-Men' starting
    in the same year), the caller should pass an explicit --volume-id."""
    target_pub = _norm_publisher(publisher)

    if name_matches is None:
        name_matches, needs_hydrate = _title_candidates(name)
        if needs_hydrate:
            name_matches = _hydrate_search_volumes(name_matches)
    def _pub_ok(v: dict) -> bool:
        if not target_pub:
            return True
        cv_pub = _norm_publisher((v.get("publisher") or {}).get("name"))
        return cv_pub == target_pub or _publisher_aliases_match(target_pub, cv_pub)

    pub_matches = [v for v in name_matches if _pub_ok(v)]

    # No ComicVine volume matched the TITLE at all. This used to be treated
    # as a dead end — no candidate list to offer, so nothing was recorded to
    # needs_volume_id.json, and the caller's not-found branch fell through to
    # marking the target done in .ingest-done.json FOREVER. That's wrong: a
    # true zero-title-match is usually just a string-format mismatch between
    # our gap-file title and ComicVine's own volume title (confirmed live:
    # "Magnus Robot Fighter Yearbook" vs ComicVine's "Magnus Yearbook", and
    # "Rai and the Future Force" vs ComicVine having no volume under that
    # exact name at all) — exactly the kind of thing a human, or a smarter
    # matcher later, can fix by pinning the right volume_id. So record it
    # to needs_volume_id.json (with an empty candidate list and a reason
    # that distinguishes it from the ambiguous-match cases above) and let
    # the caller's AMBIGUOUS_THIS_RUN check keep it out of the done-ledger
    # instead of silently disappearing it.
    if not name_matches:
        alt = _title_without_edition_suffix(name)
        if alt:
            alt_matches, needs_hydrate = _title_candidates(alt)
            if needs_hydrate:
                alt_matches = _hydrate_search_volumes(alt_matches)
            name_matches = [
                v for v in alt_matches
                if int(v.get("count_of_issues") or 0) == 1
            ]
            if name_matches:
                print(f"  matched ComicVine's title {alt!r} for {name!r} (single-book volumes only)")
                pub_matches = [v for v in name_matches if _pub_ok(v)]
    if not name_matches:
        _record_needs_volume_id(name, publisher, year, "no_title_match", [])
        return None

    # Title matched, but none of those volumes are under the requested
    # publisher (and no known alias covers the gap) — refuse rather than
    # upload a Spanish reprint as Marvel. THIS is worth recording: a future
    # matcher/alias improvement might resolve it, so it stays ambiguous
    # (retried) instead of permanently done.
    if publisher and not pub_matches:
        observed_pubs: set[str] = set()
        for v in name_matches:
            pub_name = (v.get("publisher") or {}).get("name")
            if pub_name:
                observed_pubs.add(pub_name)
        observed_list = sorted(observed_pubs)
        print(
            f"  ✗ no ComicVine volume named {name!r} with publisher {publisher!r}; "
            f"observed publishers for this title: {observed_list or '(none)'}; "
            f"skipping. Pass --volume-id to disambiguate."
        )
        _record_needs_volume_id(name, publisher, year, "publisher_mismatch", name_matches)
        return None

    candidates = pub_matches if pub_matches else name_matches

    if year is not None and candidates:
        exact = [v for v in candidates if _start_year_of(v) == year]
        if len(exact) == 1:
            return exact[0]
        if len(exact) > 1:
            # Pick the volume with the most issues. The "main" ongoing series
            # almost always has more issues than a one-shot, FCBD special,
            # variant-cover edition, or tie-in mini that ComicVine catalogs as
            # a separate volume in the same launch year. Previously we bailed
            # here, but for blockbuster Marvel/DC titles (Spider-Boy 2024,
            # Captain America 2023) that meant the user had to manually look
            # up volume_ids for the most predictable case in the dataset.
            chosen = _pick_by_issue_count(exact, name, year, publisher)
            if chosen is not None:
                return chosen
            _record_needs_volume_id(name, publisher, year, "multiple_same_start_year_tied", exact)
            return None

        near = []
        for v in candidates:
            sy = _start_year_of(v)
            if sy is not None and abs(sy - year) <= 1:
                near.append(v)
        if len(near) == 1:
            return near[0]
        if len(near) > 1:
            chosen = _pick_by_issue_count(near, name, year, publisher, near_year=True)
            if chosen is not None:
                return chosen
            _record_needs_volume_id(name, publisher, year, "multiple_near_year_tied", near)
            return None

    # Year unspecified or no near match — only return if there's exactly one
    # candidate left. Multiple → ambiguous → bail.
    if len(candidates) == 1:
        return candidates[0]
    if len(candidates) > 1:
        observed_years_set: set[int] = set()
        for v in candidates:
            sy = _start_year_of(v)
            if sy is not None:
                observed_years_set.add(sy)
        observed_years = sorted(observed_years_set)
        print(
            f"  ✗ {len(candidates)} ComicVine volumes named {name!r} "
            f"(start years: {observed_years}); refusing to guess. Pass --volume-id."
        )
        _record_needs_volume_id(name, publisher, year, "multiple_candidates", candidates)
        return None
    return None


LOOKUP_CHUNK = 10


def _resolve_chunk(chunk: list[tuple[int, dict]]) -> dict[int, tuple[dict | None, str]]:
    """Look up a chunk of upcoming targets together: their volumes, then
    the issue lists of the small ones.

    ComicVine limits search/, volumes/ and issues/ to roughly 200 calls an
    hour each, and one target at a time spent about one call per target on
    each. On 2026-10-26 the local backfill hit 420s on volumes/ after ~120
    calls in the hour and on issues/ the same way, while each batch covered
    only ~85 targets. In a chunk, lookups alternate between the name filter
    (volumes/) and search (search/), the search results share one hydrate
    call, and the small volumes share issues/ calls (_prefetch_issues).

    Returns {target index: (volume or None, find_volume's printed output)}
    so the main loop prints each target's lines under its own header. A
    target whose lookup raised anything but RateLimited is left out, and
    the main loop looks it up again the ordinary way.
    """
    gathered: list[tuple[int, dict, list[dict], bool]] = []
    for n, (idx, target) in enumerate(chunk):
        if n:
            time.sleep(1.0)  # spacing, as --vol-sleep gives one-at-a-time runs
        try:
            matches, needs_hydrate = _title_candidates(target["name"], search_first=bool(n % 2))
        except RateLimited:
            raise
        except Exception:
            continue
        gathered.append((idx, target, matches, needs_hydrate))

    to_hydrate = [v for _, _, matches, needs in gathered if needs for v in matches]
    hydrated = {v.get("id"): v for v in _hydrate_search_volumes(to_hydrate)} if to_hydrate else {}

    resolved: dict[int, tuple[dict | None, str]] = {}
    for idx, target, matches, needs_hydrate in gathered:
        if needs_hydrate:
            matches = [hydrated.get(v.get("id"), v) for v in matches]
        out = io.StringIO()
        try:
            with redirect_stdout(out):
                volume = find_volume(
                    target["name"], target.get("publisher"), target.get("year"),
                    name_matches=matches,
                )
        except RateLimited:
            raise
        except Exception:
            continue
        resolved[idx] = (volume, out.getvalue())

    _prefetch_issues([volume for volume, _ in resolved.values() if volume])
    return resolved


ISSUE_FIELDS = "id,name,issue_number,cover_date,store_date,image,associated_images,description,volume,api_detail_url"

# Issue lists fetched ahead by _prefetch_issues, keyed by volume id.
_ISSUES_CACHE: dict[int, list[dict]] = {}


def _prefetch_issues(volumes: list[dict]) -> None:
    """Fetch the issue lists of several small volumes in shared calls.

    The issues/ volume filter takes OR'd ids ("volume:1|2|3"), so volumes
    whose issue counts add up to 100 or fewer share one page. Backfill
    targets are mostly short runs and single-book trades, so a chunk of ten
    often needs one or two issues/ calls instead of ten. A volume alone in
    its group is left to fetch_issues_for_volume, which costs the same.
    """
    small = list({
        int(v["id"]): v for v in volumes
        if v and v.get("id") and int(v["id"]) not in _ISSUES_CACHE
        and 0 < int(v.get("count_of_issues") or 0) <= 100
    }.values())
    groups: list[list[int]] = []
    current: list[int] = []
    current_count = 0
    for v in small:
        count = int(v["count_of_issues"])
        if current and current_count + count > 100:
            groups.append(current)
            current, current_count = [], 0
        current.append(int(v["id"]))
        current_count += count
    if current:
        groups.append(current)
    for ids in groups:
        if len(ids) < 2:
            continue
        by_volume: dict[int, list[dict]] = {i: [] for i in ids}
        for issue in _fetch_issue_pages("|".join(map(str, ids))):
            vid = (issue.get("volume") or {}).get("id")
            if vid in by_volume:
                by_volume[vid].append(issue)
        _ISSUES_CACHE.update(by_volume)


def _fetch_issue_pages(volume_filter: str) -> list[dict]:
    offset = 0
    all_issues = []

    while True:
        data = cv_get(
            "issues/",
            {
                "filter": f"volume:{volume_filter}",
                "sort": "issue_number:asc",
                "field_list": ISSUE_FIELDS,
                "limit": 100,
                "offset": offset,
            },
        )
        results = data.get("results") or []
        all_issues.extend(results)

        number_returned = data.get("number_of_page_results", 0)
        total = data.get("number_of_total_results", 0)

        if len(all_issues) >= total or number_returned == 0:
            break

        offset += number_returned
        time.sleep(0.5)

    return all_issues


def fetch_issues_for_volume(volume_id: int) -> list[dict]:
    cached = _ISSUES_CACHE.pop(int(volume_id), None)
    if cached is not None:
        return cached
    return _fetch_issue_pages(str(volume_id))


# A long volume's issue list is one issues/ call per 100 issues: 26 for 2000
# AD. The new-release lane put 2000 AD first, its list fetch ran into
# ComicVine's 420 and the lane stopped with 82 targets untried (2026-10-25).
# When a target names the issues it is missing, a long volume fetches just
# those, one call each.
FETCH_ONLY_MISSING_ABOVE = 200


def fetch_named_issues(volume_id: int, numbers: list) -> list[dict]:
    found: dict = {}
    for number in numbers:
        base = _base_issue_number(number) or str(number).strip()
        data = cv_get(
            "issues/",
            {
                "filter": f"volume:{volume_id},issue_number:{base}",
                "field_list": ISSUE_FIELDS,
                "limit": 10,
            },
        )
        for issue in data.get("results") or []:
            found[issue.get("id")] = issue
        time.sleep(0.5)
    return list(found.values())


def download_image_bytes(url: str) -> bytes:
    resp = requests.get(url, headers=HEADERS, timeout=120)
    resp.raise_for_status()
    return resp.content


def guess_ext(url: str) -> str:
    url = url.lower()
    for ext in (".jpg", ".jpeg", ".png", ".webp"):
        if ext in url:
            return ext
    return ".jpg"


def guess_content_type(ext: str) -> str:
    if ext == ".png":
        return "image/png"
    if ext == ".webp":
        return "image/webp"
    return "image/jpeg"


# Small WebP copy of every cover for grids and search (src/lib/coverThumb.js).
# Same layout scripts/buildCoverThumbs.js backfills: w400/<storage_path>.webp
# in the public cover-thumbs bucket. Must match THUMB_WIDTH there.
THUMB_BUCKET = "cover-thumbs"
THUMB_WIDTH = 400
_thumb_warning_shown = False


def upload_cover_thumb(storage_path: str, content: bytes) -> None:
    """Best effort: a failed thumb never fails the ingest. The site falls back
    to the original for any cover without one (CoverThumbFallback.js)."""
    global _thumb_warning_shown
    try:
        from io import BytesIO
        from PIL import Image, ImageOps
    except ImportError:
        if not _thumb_warning_shown:
            print("    (Pillow not installed; skipping cover thumbs)")
            _thumb_warning_shown = True
        return
    try:
        img = ImageOps.exif_transpose(Image.open(BytesIO(content)))
        if img.mode not in ("RGB", "RGBA"):
            img = img.convert("RGB")
        if img.width > THUMB_WIDTH:
            img = img.resize((THUMB_WIDTH, round(img.height * THUMB_WIDTH / img.width)), Image.LANCZOS)
        out = BytesIO()
        # q85/method 6: q72 left blotchy blocks and smeared color that read as
        # grain in small grid tiles (2026-11-24). Pillow has no sharp-YUV
        # option; q85 matches sharp's q80 + smartSubsample in buildCoverThumbs.js.
        img.save(out, "WEBP", quality=85, method=6)
        resp = requests.post(
            f"{SUPABASE_URL}/storage/v1/object/{THUMB_BUCKET}/w{THUMB_WIDTH}/{storage_path}.webp",
            headers={
                "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
                "apikey": SUPABASE_SERVICE_ROLE_KEY,
                "Content-Type": "image/webp",
                "cache-control": "max-age=31536000",
                "x-upsert": "true",
            },
            data=out.getvalue(),
            timeout=60,
        )
        if resp.status_code not in (200, 201):
            print(f"    thumb upload failed: {resp.status_code} {resp.text[:200]}")
    except Exception as e:
        print(f"    thumb build failed: {e}")


# Stored originals are capped to this height. ComicVine originals run up to
# 13 MB; file storage hit 150 GB of the plan's 100 GB (2026-10-01) mostly from
# them. 1600 px is still sharper than any page or video render uses. Same
# rule scripts/shrinkCoverStorage.js applied to the existing bucket.
# 2026-11-24: storage was back at 122 GB, so anything over 500 KB is
# re-saved at quality 80 (no visible change at 1600 px; ~3x smaller).
MAX_COVER_HEIGHT = 1600
SHRINK_ABOVE_BYTES = 500_000
COVER_QUALITY = 80


def shrink_cover_bytes(content: bytes, content_type: str) -> bytes:
    """Re-encode a large cover at MAX_COVER_HEIGHT in the same format.
    Best effort: anything that can't be decoded, isn't large, or wouldn't
    get at least 20% smaller is returned unchanged."""
    if len(content) < SHRINK_ABOVE_BYTES or content_type == "image/gif":
        return content
    try:
        from io import BytesIO
        from PIL import Image, ImageOps
    except ImportError:
        return content
    try:
        img = ImageOps.exif_transpose(Image.open(BytesIO(content)))
        if img.height > MAX_COVER_HEIGHT:
            img = img.resize((round(img.width * MAX_COVER_HEIGHT / img.height), MAX_COVER_HEIGHT), Image.LANCZOS)
        out = BytesIO()
        if content_type == "image/png":
            img.save(out, "PNG", optimize=True)
        elif content_type == "image/webp":
            img.save(out, "WEBP", quality=COVER_QUALITY, method=4)
        else:
            if img.mode not in ("RGB", "L"):
                img = img.convert("RGB")
            img.save(out, "JPEG", quality=COVER_QUALITY, optimize=True, progressive=True)
        smaller = out.getvalue()
        return smaller if len(smaller) <= len(content) * 0.8 else content
    except Exception as e:
        print(f"    cover shrink skipped: {e}")
        return content


def upload_to_supabase_storage(storage_path: str, content: bytes, content_type: str) -> None:
    content = shrink_cover_bytes(content, content_type)
    upload_url = f"{SUPABASE_URL}/storage/v1/object/{SUPABASE_BUCKET}/{storage_path}"
    headers = {
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
        "Content-Type": content_type,
        # Without this Supabase serves every cover as no-cache, so each page
        # view re-downloaded multi-MB originals. 30 days, not a year: these
        # paths are upserted and an original can be replaced in place.
        "cache-control": "max-age=2592000",
        "x-upsert": "true",
    }
    resp = requests.post(upload_url, headers=headers, data=content, timeout=120)
    if resp.status_code not in (200, 201):
        raise RuntimeError(f"Storage upload failed: {resp.status_code} {resp.text}")
    upload_cover_thumb(storage_path, content)


def _escape_ilike(value: str) -> str:
    return (value or "").replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def update_series_cv_publisher(gcd_id: int | None, cv_publisher: str | None) -> None:
    """Scoped to the exact series row by gcd_id. Previously this matched by
    `title ilike <name>`, which hits EVERY series row sharing that literal
    title — GCD routinely has several per title across different
    eras/publishers/countries (five "Vampirella" rows: 1969 Warren, a 1974
    Mexican reprint, a German licensed edition, etc.). Ingesting any one
    ComicVine volume was blasting its publisher ("Dynamite Entertainment")
    onto all of them, corrupting resolved_publisher_cached for series that
    have nothing to do with the one actually ingested. No confident gcd_id
    match → skip the write rather than fall back to the unscoped blast."""
    if not gcd_id or not cv_publisher:
        return
    url = f"{SUPABASE_URL}/rest/v1/series"
    headers = {
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
        "Content-Type": "application/json",
        "Prefer": "return=minimal",
    }
    try:
        resp = requests.patch(
            url,
            headers=headers,
            params={"gcd_id": f"eq.{gcd_id}"},
            json={"cv_publisher": cv_publisher},
            timeout=30,
        )
        if resp.status_code not in (200, 204):
            print(f"  cv_publisher patch failed (gcd_id={gcd_id}): {resp.status_code} {resp.text[:200]}")
    except Exception as e:
        print(f"  cv_publisher patch error (gcd_id={gcd_id}): {e}")


# Cache for series_gcd_id lookups — same target shouldn't requery per issue.
_SERIES_GCD_ID_CACHE: dict[tuple, int | None] = {}
_GCD_ISSUES_BY_SERIES_CACHE: dict[int, list[dict]] = {}


def _base_issue_number(value: object) -> str | None:
    """Mirror src/lib/coverMatch.js; guarded by cover-match-cases.json."""
    match = re.match(r"^(\d+(?:\.\d+)?)", str(value or "").strip())
    return match.group(1) if match else None


def _normalize_cover_match_title(value: object) -> str:
    """Mirror normalizeTitle() in src/lib/coverMatch.js."""
    normalized = re.sub(r"[^a-z0-9]+", " ", str(value or "").lower()).strip()
    return " ".join(token for token in normalized.split() if token not in {"the", "a", "an"})


def _publisher_family(value: object) -> str | None:
    normalized = re.sub(r"[^a-z0-9]+", "", str(value or "").lower())
    families = (
        ("marvel", ("marvel", "timelycomics", "atlascomics")),
        ("dc", ("dc", "dccomics", "detectivecomics", "nationalperiodicalpublications")),
        ("dark-horse", ("darkhorse",)), ("image", ("image",)),
        ("idw", ("idw",)), ("boom", ("boom",)),
        ("dynamite", ("dynamite",)), ("valiant", ("valiant",)),
        ("oni", ("oni",)), ("archie", ("archie",)),
    )
    return next((family for family, prefixes in families if normalized.startswith(prefixes)), None)


def _publishers_compatible(left: object, right: object) -> bool:
    left_normalized = re.sub(r"[^a-z0-9]+", "", str(left or "").lower())
    right_normalized = re.sub(r"[^a-z0-9]+", "", str(right or "").lower())
    if not left_normalized or not right_normalized:
        return False
    left_family, right_family = _publisher_family(left), _publisher_family(right)
    if left_family or right_family:
        return left_family is not None and left_family == right_family
    return left_normalized == right_normalized


def _lookup_gcd_id_by_pinned_volume(volume_id: int | None) -> int | None:
    """Check series.comicvine_volume_id for a confirmed pin before falling
    back to _resolve_series_gcd_id's title-based search.

    See scripts/migrations/0022_series_comicvine_volume_id.sql: GCD carries
    many distinct series entries sharing an identical title (foreign
    reprints, book-club editions, unrelated one-shots — "Ultimate
    Spider-Man" alone has 30 entries under Marvel Comics), so a fresh
    title/publisher/year search can land on a DIFFERENT wrong entry each
    ingest run even though ComicVine's own volume match stays consistent.
    Once a series' correct volume is confirmed (via
    scripts/backfillSeriesComicvineVolumeId.js or a relink repair script),
    this pin removes that ambiguity entirely for every future run.

    BUG FOUND AND FIXED 2026-08-28: this used to fetch with `limit: 1` and
    trust whatever row came back — but 448+ ComicVine volumes have MULTIPLE
    series rows pinned to DIFFERENT gcd_ids (the same duplicate-series
    problem the docstring above describes, just on the series-row side
    instead of the title-search side). With no ORDER BY, "the first row
    Postgres returns" is not stable across requests, so this function was
    silently flip-flopping canonical_covers.series_gcd_id for any
    ambiguously-pinned volume every time the hourly ingest touched it —
    actively undoing scripts/repairAllCoverSeriesLinks.js's fixes (and the
    same night's resolveAmbiguousPins.js remediation) on the very next run.
    That's what the cover-ingest health check started catching post-2026-08-27
    (the "mislink" mode dry-run kept finding fresh damage on titles that had
    already been fixed hours earlier). Fixed the same way as the Node-side
    fetchPinnedGcdIdByVolume(): a pin is only trusted when every matching
    series row agrees on the same gcd_id. Ambiguous ones fall through to
    _resolve_series_gcd_id's title search instead of guessing.
    """
    if not volume_id:
        return None
    try:
        headers = {
            "apikey": SUPABASE_SERVICE_ROLE_KEY,
            "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        }
        resp = requests.get(
            f"{SUPABASE_URL}/rest/v1/series",
            headers=headers,
            params={
                "select": "gcd_id",
                "comicvine_volume_id": f"eq.{volume_id}",
                "gcd_id": "not.is.null",
                "limit": "200",
            },
            timeout=15,
        )
        if resp.status_code == 200:
            gcd_ids = {row.get("gcd_id") for row in resp.json() if row.get("gcd_id") is not None}
            if len(gcd_ids) == 1:
                return gcd_ids.pop()
            if len(gcd_ids) > 1:
                print(
                    f"  pinned volume {volume_id} has {len(gcd_ids)} conflicting gcd_id "
                    "pins across series rows — not trusting any, falling back to title search"
                )
    except Exception:
        pass
    return None


def _resolve_series_gcd_id(
    target_name: str | None,
    cv_volume_name: str | None,
    year: int | None,
    publisher: str | None,
) -> int | None:
    """Find the gcd_series id for a target so canonical_covers can store it
    alongside the cover row. Joins downstream (library-hydrate etc.) prefer
    this integer over fragile series_title string matching.

    Strategy: try the target name first (came from our DB via the gap file,
    so the closest match). Fall back to the CV-returned volume name. When
    multiple series share the same title, prefer the one whose
    year_start_cached is closest to the target year.

    Returns None if no confident match — downstream code handles this by
    falling back to the legacy title-string join.
    """
    if not target_name and not cv_volume_name:
        return None
    key = (target_name, cv_volume_name, year, publisher)
    if key in _SERIES_GCD_ID_CACHE:
        return _SERIES_GCD_ID_CACHE[key]

    def _query(title: str) -> list[dict]:
        try:
            headers = {
                "apikey": SUPABASE_SERVICE_ROLE_KEY,
                "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
            }
            base_params = {
                "select": "gcd_id,title,year_start_cached,resolved_publisher_cached",
                "gcd_id": "not.is.null", "limit": "100",
            }
            resp = requests.get(
                f"{SUPABASE_URL}/rest/v1/series",
                headers=headers,
                params={**base_params, "title": f"eq.{title}"},
                timeout=15,
            )
            if resp.status_code == 200 and resp.json():
                return resp.json()

            normalized = _normalize_cover_match_title(title)
            pattern = "*" + "*".join(normalized.split()) + "*"
            resp = requests.get(
                f"{SUPABASE_URL}/rest/v1/series",
                headers=headers,
                params={**base_params, "title": f"ilike.{pattern}"},
                timeout=15,
            )
            if resp.status_code != 200:
                return []
            return [
                row for row in (resp.json() or [])
                if _normalize_cover_match_title(row.get("title")) == normalized
            ]
        except Exception:
            return []

    def _title_forms(title: str) -> list[str]:
        without_the = re.sub(r"^the\s+", "", title, flags=re.IGNORECASE)
        return list(dict.fromkeys((title, without_the, f"The {without_the}")))

    candidates = []
    for nm in (target_name, cv_volume_name):
        if nm:
            candidates = []
            for form in _title_forms(nm):
                candidates.extend(_query(form))
            candidates = list({int(row["gcd_id"]): row for row in candidates}.values())
            if candidates:
                break

    # A sole title match is already unambiguous. Publisher metadata is strict
    # (missing values and unknown imprints are incompatible), so only use it
    # to disambiguate when there is actually more than one candidate.
    if publisher and len(candidates) > 1:
        candidates = [
            candidate for candidate in candidates
            if _publishers_compatible(publisher, candidate.get("resolved_publisher_cached"))
        ]

    chosen = None
    if len(candidates) == 1:
        chosen = candidates[0].get("gcd_id")
    elif len(candidates) > 1 and year is not None:
        ranked = []
        for c in candidates:
            ys = c.get("year_start_cached")
            if ys is None:
                continue
            delta = abs(int(ys) - int(year))
            ranked.append((delta, int(c.get("gcd_id")), c))
        ranked.sort(key=lambda item: (item[0], item[1]))
        if ranked and ranked[0][0] <= 3:
            runner_delta = ranked[1][0] if len(ranked) > 1 else None
            if runner_delta is None or runner_delta - ranked[0][0] >= 2:
                chosen = ranked[0][2].get("gcd_id")

    _SERIES_GCD_ID_CACHE[key] = chosen
    return chosen


def _load_gcd_issues(series_gcd_id: int) -> list[dict]:
    series_gcd_id = int(series_gcd_id)
    if series_gcd_id in _GCD_ISSUES_BY_SERIES_CACHE:
        return _GCD_ISSUES_BY_SERIES_CACHE[series_gcd_id]

    rows: list[dict] = []
    page_size = 1000
    offset = 0
    while True:
        resp = requests.get(
            f"{SUPABASE_URL}/rest/v1/gcd_issues",
            headers={
                "apikey": SUPABASE_SERVICE_ROLE_KEY,
                "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
            },
            params={
                "select": "gcd_id,issue_number,title,publication_date,key_date,publisher_gcd_id,variant_of_gcd_id",
                "series_gcd_id": f"eq.{series_gcd_id}",
                "order": "gcd_id.asc",
                "limit": str(page_size),
                "offset": str(offset),
            },
            timeout=30,
        )
        resp.raise_for_status()
        page = resp.json() or []
        rows.extend(page)
        if len(page) < page_size:
            break
        offset += page_size
    _GCD_ISSUES_BY_SERIES_CACHE[series_gcd_id] = rows
    return rows


def _volume_overflows_series(volume: dict, series_gcd_id: int | None) -> tuple[int, int] | None:
    """(ComicVine count, GCD base-issue count) when the volume is far bigger
    than the GCD series its covers would be filed under, else None.

    Every cover of a matched volume lands on the target series, matched issue
    or not. A 2026-10-26 audit found 155 series holding more covers than they
    have issues (6,427 covers): Wonder Woman (1987)'s 228 on a one-book 1995
    Abbeville "Wonder Woman", 52 Harley Quinn in Paradise webtoon episodes on
    a one-book 2026 print edition, and that night ComicVine's 631-issue
    Spirit Section volume on a 12-issue GCD series. The real series show
    blanks and the ingest can't repair them, since the covers already exist.
    The slack (2x, or 10 more) leaves room for GCD lagging new issues."""
    try:
        cv_count = int(volume.get("count_of_issues") or 0)
    except (TypeError, ValueError):
        return None
    if not series_gcd_id or cv_count <= 0:
        return None
    gcd_count = len([
        i for i in _load_gcd_issues(int(series_gcd_id))
        if not i.get("variant_of_gcd_id")
    ])
    if gcd_count <= 0 or cv_count <= max(2 * gcd_count, gcd_count + 10):
        return None
    return cv_count, gcd_count


def _resolve_gcd_issue_id(
    series_gcd_id: int | None, issue_number: object, volume_issue_count: int | None = None
) -> tuple[int | None, str]:
    """Mirror resolveGcdIssueId() in src/lib/coverMatch.js, plus one
    ingest-only rule (volume_issue_count; the JS side never passes it)."""
    if series_gcd_id is None:
        return None, "unresolved"
    issues = _load_gcd_issues(int(series_gcd_id))
    # Trades, omnibuses, graphic novels and one-shots are "[nn]" in GCD while
    # ComicVine numbers them "1", so no number ever matches and the cover
    # lands with gcd_issue_id null, which the issue page can't resolve for an
    # unnumbered issue. When both sides are a single book, they are the same
    # book (Resurrection of Magneto TPB, Magneto Was Right; 2026-10-24).
    base_issues = [i for i in issues if not i.get("variant_of_gcd_id")]
    if (
        volume_issue_count == 1
        and len(base_issues) == 1
        and _base_issue_number(base_issues[0].get("issue_number")) is None
    ):
        return int(base_issues[0]["gcd_id"]), "resolved"
    raw = str(issue_number or "").strip()
    candidates = [i for i in issues if str(i.get("issue_number") or "").strip() == raw]
    if not candidates:
        base = _base_issue_number(raw)
        if base:
            candidates = [i for i in issues if _base_issue_number(i.get("issue_number")) == base]
    if len(candidates) > 1:
        signatures = {
            (
                issue.get("issue_number"),
                issue.get("title"),
                issue.get("publication_date"),
                issue.get("key_date"),
                issue.get("publisher_gcd_id"),
            )
            for issue in candidates
        }
        # The local GCD mirror occasionally duplicates identical catalog rows.
        # Collapse only exact metadata duplicates; real variants stay ambiguous.
        if len(signatures) == 1:
            candidates = [min(candidates, key=lambda issue: int(issue["gcd_id"]))]
    if len(candidates) == 1:
        return int(candidates[0]["gcd_id"]), "resolved"
    return None, "series-only"



# Covers taken off the site (migration 0131, Dec 30, 2026: no nudity, all ages).
# Loaded once per run. A hidden issue cover or variant image is skipped before
# anything is downloaded; the database triggers are the backstop.
_HIDDEN_COVERS = None


def load_hidden_covers() -> dict:
    global _HIDDEN_COVERS
    if _HIDDEN_COVERS is not None:
        return _HIDDEN_COVERS
    hidden = {"external": set(), "gcd": set(), "images": set()}
    url = f"{SUPABASE_URL}/rest/v1/hidden_covers"
    headers = {"Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}", "apikey": SUPABASE_SERVICE_ROLE_KEY}
    offset = 0
    try:
        while True:
            resp = requests.get(
                url,
                headers=headers,
                params={"select": "kind,source,external_issue_id,gcd_issue_id,source_image_id", "order": "id", "offset": offset, "limit": 1000},
                timeout=60,
            )
            if resp.status_code == 404 or (resp.status_code == 400 and "hidden_covers" in resp.text):
                break  # table not created yet (before migration 0131)
            if resp.status_code != 200:
                # Never stop the ingest over this: the 0131 triggers still refuse the rows.
                print(f"warning: hidden covers lookup failed: {resp.status_code} {resp.text[:200]}")
                break
            rows = resp.json()
            for row in rows:
                if row.get("kind") == "cover":
                    if row.get("external_issue_id"):
                        hidden["external"].add((row.get("source"), str(row["external_issue_id"])))
                    if row.get("gcd_issue_id") is not None:
                        hidden["gcd"].add(int(row["gcd_issue_id"]))
                elif row.get("kind") == "variant" and row.get("source_image_id"):
                    hidden["images"].add((row.get("source"), str(row["source_image_id"])))
            if len(rows) < 1000:
                break
            offset += 1000
    except requests.RequestException as e:
        print(f"warning: hidden covers lookup failed: {e}")
    _HIDDEN_COVERS = hidden
    if hidden["external"] or hidden["images"]:
        print(f"hidden covers: {len(hidden['external'])} issue covers, {len(hidden['images'])} variant images skipped")
    return hidden


def cover_is_hidden(source: str, external_issue_id, gcd_issue_id) -> bool:
    hidden = load_hidden_covers()
    if external_issue_id is not None and (source, str(external_issue_id)) in hidden["external"]:
        return True
    return gcd_issue_id is not None and int(gcd_issue_id) in hidden["gcd"]


def variant_is_hidden(source: str, source_image_id) -> bool:
    return source_image_id is not None and (source, str(source_image_id)) in load_hidden_covers()["images"]

def upsert_cover_row(row: dict) -> dict | None:
    url = f"{SUPABASE_URL}/rest/v1/{SUPABASE_TABLE}"
    headers = {
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=representation",
    }
    resp = requests.post(
        url,
        headers=headers,
        params={"on_conflict": "source_issue_url"},
        json=[row],
        timeout=60,
    )
    if resp.status_code not in (200, 201):
        raise RuntimeError(f"DB upsert failed: {resp.status_code} {resp.text}")
    rows = resp.json() if resp.content else []
    return rows[0] if rows else None


def fetch_canonical_cover_row(source_issue_url: str) -> dict | None:
    url = f"{SUPABASE_URL}/rest/v1/{SUPABASE_TABLE}"
    headers = {"Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}", "apikey": SUPABASE_SERVICE_ROLE_KEY}
    resp = requests.get(url, headers=headers, params={"select": "id,gcd_issue_id,original_cover_url,storage_path", "source_issue_url": f"eq.{source_issue_url}", "limit": 1}, timeout=60)
    if resp.status_code != 200:
        raise RuntimeError(f"Canonical cover lookup failed: {resp.status_code} {resp.text}")
    rows = resp.json()
    return rows[0] if rows else None


def upsert_variant_row(row: dict) -> None:
    url = f"{SUPABASE_URL}/rest/v1/cover_variants"
    headers = {
        "Authorization": f"Bearer {SUPABASE_SERVICE_ROLE_KEY}",
        "apikey": SUPABASE_SERVICE_ROLE_KEY,
        "Content-Type": "application/json",
        "Prefer": "resolution=merge-duplicates,return=minimal",
    }
    resp = requests.post(url, headers=headers, params={"on_conflict": "source,source_image_id"}, json=[row], timeout=60)
    if resp.status_code not in (200, 201):
        raise RuntimeError(f"Variant upsert failed: {resp.status_code} {resp.text}")


def get_volume(volume_id: int) -> dict:
    data = cv_get(
        f"volume/4050-{volume_id}/",
        {
            "field_list": "id,name,publisher,start_year,api_detail_url,count_of_issues",
        },
    )
    return data.get("results") or {}


def main():
    args = parse_cli()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    uploaded_rows = []
    # "Upserted N issue rows" below counts every row we touched, including
    # issues that already had a cover and just got their storage_path/variant
    # data re-upserted via --skip-existing's "refreshing variants" path. That
    # overstated a real run 63x (1,971 reported vs 31 actually-new rows,
    # confirmed 2026-08-25) because upsert_cover_row() runs unconditionally
    # even for already-covered issues. Track genuinely-new separately so the
    # final summary line isn't misleading about how much ground was covered.
    total_new_issue_successes = 0

    if args.volume_id:
        vid = parse_volume_id(args.volume_id)
        if not vid:
            print(f"Could not parse --volume-id: {args.volume_id!r}", file=sys.stderr)
            sys.exit(2)

        # Pre-flight: fetch volume details and confirm with the user BEFORE
        # downloading any covers. Without this, a wrong ID silently ingests
        # whatever's at that volume (which is how Donald Duck #1-N ended up
        # tagged as Uncanny X-Men).
        try:
            preview = get_volume(vid)
        except Exception as e:
            print(f"Could not fetch ComicVine volume {vid}: {e}", file=sys.stderr)
            sys.exit(2)

        if not preview:
            print(f"ComicVine returned no volume for id {vid}.", file=sys.stderr)
            sys.exit(2)

        preview_pub = (preview.get("publisher") or {}).get("name") or "(unknown)"
        preview_name = preview.get("name") or "(unknown)"
        preview_year = preview.get("start_year") or "?"
        preview_count = preview.get("count_of_issues") or "?"

        print()
        print("─" * 70)
        print(f"  About to ingest ComicVine volume {vid}:")
        print(f"    Name:         {preview_name}")
        print(f"    Publisher:    {preview_pub}")
        print(f"    Start year:   {preview_year}")
        print(f"    Issue count:  {preview_count}")
        print("─" * 70)

        # Optional safety: hard-fail if --expect-publisher disagrees.
        if args.expect_publisher:
            if _norm_publisher(preview_pub) != _norm_publisher(args.expect_publisher):
                print(
                    f"  ✗ publisher mismatch: expected {args.expect_publisher!r}, "
                    f"got {preview_pub!r}. Aborting.",
                    file=sys.stderr,
                )
                sys.exit(3)

        if not args.yes:
            try:
                answer = input("  Proceed? [y/N] ").strip().lower()
            except EOFError:
                answer = ""
            if answer not in ("y", "yes"):
                print("  Aborted by user.")
                sys.exit(0)

        targets = [{"name": None, "publisher": None, "year": None, "volume_id": vid}]
        source_label = f"--volume-id {vid}"
    elif args.targets:
        targets = load_targets_from_file(args.targets)
        if args.newest_first:
            targets.reverse()
        source_label = f"--targets {args.targets}"
    else:
        targets = TARGET_VOLUMES
        source_label = "TARGET_VOLUMES (hardcoded)"

    if not targets:
        # Exit 0, not 1. An empty queue is the goal state, not a failure:
        # gap-user-collected.json is supposed to shrink to nothing as
        # coverage improves. This used to exit 1, which is the single reason
        # every ingest lane in cover-ingest.yml carried a blanket
        # continue-on-error — and that blanket then swallowed real crashes
        # too, the same way it hid a dead GCD format sync for a day (#103).
        # With this exiting 0, a non-zero exit from a lane means something
        # actually went wrong and the workflow can say so.
        print(f"No target volumes to process (source: {source_label}). Nothing to do.")
        sys.exit(0)

    print(
        f"Processing {len(targets)} target volume(s) "
        f"(source: {source_label}, "
        f"skip-existing: {bool(args.skip_existing)}, "
        f"max-search-calls: {args.max_search_calls}, "
        f"vol-sleep: {args.vol_sleep}s)"
    )

    limit_per_volume = args.limit if args.limit is not None else LIMIT_TEST
    rate_limited = False

    # Done-ledger only applies to --targets runs (a single --volume-id has no
    # list to sweep). --ignore-done starts fresh without touching the file.
    use_ledger = bool(args.targets) and not args.ignore_done and not args.dry_run
    done = _load_done(args.done_file) if use_ledger else {}
    if use_ledger and done:
        print(f"Done-ledger: {len(done)} target(s) already processed — will skip before searching.")
    skipped_done = 0

    # Backoff ledger: load the needs-volume-id backlog up front so a target
    # still inside its cooldown window can be skipped before a search call is
    # spent on it. --targets runs only (a single --volume-id has no queue to
    # protect). Deliberately NOT gated on --dry-run, so a dry run reports the
    # same queue position a real run would reach.
    backlog_bootstrapped = load_needs_volume_id_prior(args.needs_volume_id_out)
    use_backoff = bool(args.targets) and not args.ignore_backoff
    if use_backoff and NEEDS_VOLUME_ID_PRIOR:
        bootstrap_note = (
            f", {backlog_bootstrapped} given a first cooldown window"
            if backlog_bootstrapped
            else ""
        )
        print(
            f"Retry-backoff: {len(NEEDS_VOLUME_ID_PRIOR)} unresolved target(s) in "
            f"{args.needs_volume_id_out}{bootstrap_note} — those still inside "
            f"their window are skipped before searching."
        )
    skipped_backoff = 0

    def _done_skip(t: dict) -> bool:
        return bool(
            use_ledger and not args.volume_id
            and _is_done_fresh(done, _done_key(t), args.done_ttl_days)
        )

    def _backoff_skip(t: dict) -> bool:
        return bool(
            use_backoff and not args.volume_id
            and _is_backing_off(_backlog_key(t.get("name"), t.get("publisher"), t.get("year")))
        )

    def _next_lookups(start: int, size: int) -> list[tuple[int, dict]]:
        """The next `size` targets this run will look up by title, skipping
        exactly what the loop below skips."""
        chunk: list[tuple[int, dict]] = []
        for i in range(start, len(targets)):
            if len(chunk) >= size:
                break
            t = targets[i]
            if t.get("volume_id") or _done_skip(t) or _backoff_skip(t):
                continue
            chunk.append((i, t))
        return chunk

    # Volumes (and issue lists) looked up ahead by _resolve_chunk.
    resolved: dict[int, tuple[dict | None, str]] = {}
    started_at = time.monotonic()
    time_capped = False

    for t_idx, target in enumerate(targets):
        # Skip already-processed targets BEFORE spending a search call. This is
        # what makes successive runs advance down the list instead of re-grinding
        # the top. (Skip happens before the budget check so done targets are free.)
        if _done_skip(target):
            skipped_done += 1
            continue

        # Cooldown skip: this target failed to resolve recently and is still
        # inside its retry-backoff window. Skipping it BEFORE the budget check
        # (exactly like the done-ledger skip above) is the entire point — it is
        # what stops a wall of currently-unresolvable targets from eating the
        # whole --max-search-calls budget every run and starving every
        # resolvable target behind them.
        #
        # Explicit volume IDs avoid a search call, but image-less issues still
        # consume issue/detail work. Honor their recorded cooldown so they do
        # not loop on every hourly run.
        if _backoff_skip(target):
            skipped_backoff += 1
            continue

        # Budget check: stop BEFORE making the next search if we're already
        # past the cap. Cleaner than getting a 420 mid-run. A target looked
        # up in an earlier chunk has already paid for its lookup.
        prefetched = t_idx in resolved
        search_volume_used = REQUEST_COUNTER["search"] + REQUEST_COUNTER["volume"]
        if not prefetched and search_volume_used >= args.max_search_calls:
            print(
                f"\n── Budget cap reached "
                f"({search_volume_used} search+volume calls ≥ {args.max_search_calls}). "
                f"Exiting cleanly. Re-run later with --skip-existing to resume."
            )
            break
        if (
            not prefetched
            and args.max_issue_calls is not None
            and REQUEST_COUNTER["issues"] >= args.max_issue_calls
        ):
            print(
                f"\n── Issue-call cap reached "
                f"({REQUEST_COUNTER['issues']} issues calls ≥ {args.max_issue_calls}). "
                f"Exiting cleanly. Re-run later with --skip-existing to resume."
            )
            break
        elapsed_min = (time.monotonic() - started_at) / 60
        if args.max_minutes is not None and elapsed_min >= args.max_minutes:
            print(
                f"\n── Time cap reached ({elapsed_min:.1f} min ≥ {args.max_minutes:g}). "
                f"Exiting cleanly. Re-run later with --skip-existing to resume."
            )
            break
        volume_name = target["name"]
        publisher_name = target.get("publisher")
        explicit_volume_id = target.get("volume_id")

        print(f"\n=== Processing volume: {volume_name} ({publisher_name or 'any publisher'}) ===")

        try:
            if explicit_volume_id:
                volume = get_volume(explicit_volume_id)
                print(f"  using explicit volume id: {explicit_volume_id}")
            else:
                if not prefetched and args.targets:
                    room = max(1, args.max_search_calls - search_volume_used)
                    resolved.update(_resolve_chunk(_next_lookups(t_idx, min(LOOKUP_CHUNK, room))))
                if t_idx in resolved:
                    volume, lookup_log = resolved.pop(t_idx)
                    print(lookup_log, end="")
                else:
                    volume = find_volume(volume_name, publisher_name, target.get("year"))

            if not volume:
                print(f"  volume not found: {volume_name}")
                # Only mark done if find_volume() had genuinely nothing to
                # record (shouldn't happen in practice — every return-None
                # branch in find_volume() now calls _record_needs_volume_id,
                # including the true zero-title-match case fixed 2026-09).
                # Ambiguous-match AND zero-match failures might be
                # resolvable later (matcher improvement, title alias, a
                # human pinning --volume-id) — marking them done would
                # silently lock them out of every future run forever, with
                # no trace anywhere. AMBIGUOUS_THIS_RUN is populated by
                # _record_needs_volume_id in every recording branch of
                # find_volume(), zero-match included.
                was_ambiguous = (
                    volume_name,
                    publisher_name,
                    target.get("year"),
                ) in AMBIGUOUS_THIS_RUN
                if use_ledger and not args.volume_id and not was_ambiguous:
                    done[_done_key(target)] = _now_iso()
                    _save_done(args.done_file, done)
                continue

            print(
                "  matched volume:",
                volume.get("name"),
                "| id:",
                volume.get("id"),
                "| publisher:",
                (volume.get("publisher") or {}).get("name"),
                "| issue count:",
                volume.get("count_of_issues"),
            )

            # A series_gcd_id hint names one exact GCD series. A title search
            # that settled on a neighbouring start year found some other
            # volume (Captain America 2026 one-shot -> the 2025 ongoing), and
            # the hint would file that volume's covers under the wrong series.
            if (
                target.get("series_gcd_id")
                and not explicit_volume_id
                and target.get("year")
                and _start_year_of(volume) != int(target["year"])
                and not _same_book_off_by_a_year(volume, target)
            ):
                print(
                    f"  ✗ matched a {_start_year_of(volume)} volume for a {target['year']} "
                    f"series with a GCD hint; not trusting it. Pass --volume-id."
                )
                _record_needs_volume_id(
                    volume_name, publisher_name, target.get("year"),
                    "series_hint_year_mismatch", [volume],
                )
                continue

            cv_pub_name = (volume.get("publisher") or {}).get("name")

            # Resolve gcd_series id for this volume so canonical_covers rows
            # can be joined by integer ID instead of fragile title string.
            # Falls back to None silently — downstream code tolerates it.
            # Resolved BEFORE the cv_publisher write below so that write can
            # be scoped to this exact row instead of every same-titled one.
            #
            # Check the permanent pin first — see
            # _lookup_gcd_id_by_pinned_volume's docstring for why this must
            # come before the title-based fallback, not after.
            target_gcd_id = target.get("series_gcd_id") or _lookup_gcd_id_by_pinned_volume(volume.get("id"))
            if target.get("series_gcd_id"):
                print(f"  using target series_gcd_id: {target_gcd_id}")
            elif target_gcd_id:
                print(f"  using pinned series_gcd_id: {target_gcd_id}")
            else:
                target_gcd_id = _resolve_series_gcd_id(
                    volume_name,
                    volume.get("name"),
                    target.get("year") or volume.get("start_year"),
                    cv_pub_name,
                )

            overflow = _volume_overflows_series(volume, target_gcd_id)
            if overflow:
                cv_count, gcd_count = overflow
                print(
                    f"  ✗ volume has {cv_count} issues but GCD series {target_gcd_id} has "
                    f"{gcd_count}; not filing them under it. Pass --volume-id."
                )
                _record_needs_volume_id(
                    volume_name, publisher_name, target.get("year"),
                    "volume_larger_than_series", [volume],
                )
                continue

            # Resolved — drop any stale backlog entry (and its cooldown) for
            # this target on write. Covers the case where a publisher alias,
            # a pinned volume id, or a matcher improvement fixes something
            # that used to fail. This must come after every refusal above:
            # write_needs_volume_id() drops records whose key is resolved, so
            # marking it first threw away the volume_larger_than_series record
            # and its cooldown, and the pinned, keys and new-release lanes
            # re-fetched the same refused volumes every hour (Dec 2026: the
            # same 18, 15 and 1 volumes each run, 0 covers).
            RESOLVED_THIS_RUN.add(
                _backlog_key(volume_name, publisher_name, target.get("year"))
            )

            if cv_pub_name and not args.dry_run:
                update_series_cv_publisher(target_gcd_id, cv_pub_name)

            volume_id = volume["id"]
            missing_numbers = [n for n in (target.get("missing") or []) if str(n).strip()]
            if missing_numbers and int(volume.get("count_of_issues") or 0) > FETCH_ONLY_MISSING_ABOVE:
                issues = fetch_named_issues(volume_id, missing_numbers)
                print(f"  long volume: fetched only the missing issue(s) {', '.join(map(str, missing_numbers))}")
            else:
                issues = fetch_issues_for_volume(volume_id)
            print(f"  fetched {len(issues)} issues")

            if limit_per_volume:
                issues = issues[:limit_per_volume]
                print(f"  testing first {len(issues)} issues only")

            already_uploaded: set[str] = set()
            if args.skip_existing:
                already_uploaded = fetch_existing_storage_paths(volume_id)
                if already_uploaded:
                    print(
                        f"  skip-existing: {len(already_uploaded)} issues already have covers"
                    )

            # Confirmed 2026-08-09 audit: marking a target done just because
            # the loop reached the end (no crash/rate-limit) let volumes with
            # zero real covers get permanently skipped — 5 of 40 sampled
            # done-ledger entries had 0 canonical_covers rows despite having
            # real issues (e.g. Deadpool 2021: 8 issues, 0 covers, still
            # marked done). Track real success so the done-mark below can
            # tell "nothing new landed" apart from "genuinely finished."
            new_issue_attempts = 0
            new_issue_successes = 0

            for idx, issue in enumerate(issues, start=1):
                # One long volume can outlast the whole cap: on 2026-10-26 The
                # Spirit's 631 newspaper sections and then 174 issues of
                # Adventures into the Unknown ran a local batch into its shell
                # timeout. Stop between issues instead; the volume is not
                # marked done, so --skip-existing picks up the rest next run.
                if args.max_minutes is not None and (time.monotonic() - started_at) / 60 >= args.max_minutes:
                    print(
                        f"\n── Time cap reached mid-volume at issue {idx}/{len(issues)}. "
                        f"Exiting cleanly; the rest resume next run."
                    )
                    time_capped = True
                    break
                issue_number_key = (
                    str(issue.get("issue_number") or "").strip().lower()
                )
                issue_id = issue.get("id")
                issue_title = issue.get("name") or f"Issue {issue.get('issue_number')}"
                issue_number = issue.get("issue_number")
                api_detail_url = issue.get("api_detail_url")
                existing_cover = None
                if issue_number_key and issue_number_key in already_uploaded:
                    if args.missing_only:
                        continue
                    existing_cover = fetch_canonical_cover_row(
                        api_detail_url or f"comicvine-issue-{issue_id}"
                    )
                    print(
                        f"  [{idx}/{len(issues)}] existing cover; refreshing variants "
                        f"#{issue.get('issue_number')}"
                    )
                image = issue.get("image") or {}
                cover_url = (
                    image.get("original_url")
                    or image.get("super_url")
                    or image.get("large_url")
                    or image.get("medium_url")
                    or image.get("small_url")
                    or image.get("thumb_url")
                )

                print(f"  [{idx}/{len(issues)}] {issue_title} #{issue_number}")

                series_year = None
                for date_value in (issue.get("cover_date"), issue.get("store_date")):
                    m = re.search(r"\b(18|19|20)\d{2}\b", str(date_value or ""))
                    if m:
                        series_year = int(m.group(0))
                        break

                comicvine_volume_id = None
                try:
                    comicvine_volume_id = int(volume.get("id")) if volume.get("id") else None
                except Exception:
                    comicvine_volume_id = None

                gcd_issue_id, match_confidence = _resolve_gcd_issue_id(
                    target_gcd_id, issue_number,
                    volume_issue_count=int(volume.get("count_of_issues") or 0) or len(issues),
                )
                print(
                    f"    match: series_gcd_id={target_gcd_id} "
                    f"gcd_issue_id={gcd_issue_id} confidence={match_confidence}"
                )
                if cover_is_hidden("comicvine", issue_id, gcd_issue_id):
                    print("    hidden cover (not shown on the site); skipped")
                    continue

                storage_path = None
                if existing_cover and existing_cover.get("storage_path"):
                    storage_path = existing_cover["storage_path"]
                elif cover_url and not args.dry_run:
                    try:
                        ext = guess_ext(cover_url)
                        safe_series = slugify(volume.get("name"))
                        safe_issue = slugify(issue_title)

                        storage_path = (
                            f"comicvine/{safe_series}/vol-{comicvine_volume_id}/"
                            f"{issue_id}-{safe_issue}{ext}"
                        )

                        image_bytes = download_image_bytes(cover_url)
                        upload_to_supabase_storage(
                            storage_path,
                            image_bytes,
                            guess_content_type(ext),
                        )
                    except Exception as e:
                        print(f"    image upload failed: {e}")
                        storage_path = None

                if not (issue_number_key and issue_number_key in already_uploaded):
                    new_issue_attempts += 1
                    if storage_path:
                        new_issue_successes += 1

                row = {
                    "source": "comicvine",
                    "source_issue_url": api_detail_url or f"comicvine-issue-{issue_id}",
                    "external_issue_id": str(issue_id),
                    "comicvine_volume_id": comicvine_volume_id,
                    "series_year": series_year,
                    "series_title": volume.get("name"),
                    "series_gcd_id": target_gcd_id,
                    "gcd_issue_id": gcd_issue_id,
                    "match_confidence": match_confidence,
                    "issue_title": issue_title,
                    "issue_number": issue_number,
                    "publisher": ((volume.get("publisher") or {}).get("name")),
                    "cover_date": issue.get("cover_date"),
                    "in_store_date": issue.get("store_date"),
                    "description": issue.get("description"),
                    "original_cover_url": cover_url,
                    "storage_path": storage_path,
                }

                canonical_row = existing_cover
                if args.dry_run:
                    uploaded_rows.append(row)
                else:
                    try:
                        canonical_row = upsert_cover_row(row)
                        if not canonical_row:
                            canonical_row = fetch_canonical_cover_row(row["source_issue_url"])
                        uploaded_rows.append(row)
                    except Exception as e:
                        print(f"    db upsert failed: {e}")

                # ComicVine returns additional cover art in associated_images
                # on the same bulk issue response. Keep the primary cover in
                # canonical_covers and store only additional images here.
                if canonical_row and canonical_row.get("id"):
                    primary_url = cover_url or canonical_row.get("original_cover_url")
                    variants = issue.get("associated_images") or []
                    for variant_idx, variant in enumerate(variants):
                        variant_url = (variant or {}).get("original_url") or (variant or {}).get("super_url")
                        source_image_id = (variant or {}).get("id")
                        if not variant_url or source_image_id is None or variant_url == primary_url:
                            continue
                        if variant_idx >= args.max_variant_images_per_issue:
                            break
                        if variant_is_hidden("comicvine", source_image_id):
                            continue
                        variant_storage_path = None
                        if not args.dry_run:
                            try:
                                ext = guess_ext(variant_url)
                                safe_series = slugify(volume.get("name"))
                                safe_issue = slugify(issue_title)
                                variant_storage_path = (
                                    f"comicvine/{safe_series}/vol-{comicvine_volume_id}/"
                                    f"{issue_id}-{safe_issue}-variant-{variant_idx + 1}{ext}"
                                )
                                variant_bytes = download_image_bytes(variant_url)
                                upload_to_supabase_storage(variant_storage_path, variant_bytes, guess_content_type(ext))
                            except Exception as e:
                                print(f"    variant image upload failed: {e}")
                        if not args.dry_run:
                            try:
                                upsert_variant_row({
                                    "canonical_cover_id": canonical_row["id"],
                                    "gcd_issue_id": int(gcd_issue_id) if gcd_issue_id is not None else None,
                                    "source": "comicvine",
                                    "source_image_id": str(source_image_id),
                                    "original_url": variant_url,
                                    "storage_path": variant_storage_path,
                                    "caption": (variant or {}).get("caption"),
                                    "image_tags": (variant or {}).get("image_tags"),
                                    "sort_order": variant_idx,
                                })
                            except Exception as e:
                                print(f"    variant db upsert failed: {e}")

                time.sleep(0.5)

            if time_capped:
                total_new_issue_successes += new_issue_successes
                break

            # Reached the end of this volume's issues without a rate-limit or
            # crash. Only mark it done if that actually meant something: either
            # every issue was already covered from a prior run, or at least one
            # newly-attempted issue actually got a cover this run. A volume
            # where every new issue failed (bad image URL, upload error, no
            # GCD match) looks identical to a healthy run at the "no crash"
            # level — mark that done and it's stuck silently forever. Let it
            # get retried instead.
            # The guard above only covered "attempted some, got none". It
            # missed "attempted none at all", because `fully_stuck` requires
            # new_issue_attempts > 0. A volume whose issue list yields nothing
            # to attempt — ComicVine returned zero issues, or every issue was
            # filtered out before the upload branch — lands here with
            # attempts == 0, successes == 0, and gets marked done as though it
            # finished cleanly.
            #
            # Found live 2026-09-22 by working backwards from four series in
            # gap-user-collected.json, the FIRST and highest-priority ingest
            # lane, which runs hourly and had never resolved them: Starmasters
            # (1995), Robin II (1991), G.I. Joe Comics Magazine (1986) and
            # Fantastic Four: World's Greatest Comics Magazine (2001). All
            # four were marked done in .ingest-done.json with zero covers and
            # no ComicVine pin on the series — skipped for free every run
            # while still sitting in the priority queue looking like active
            # work. Real user libraries were showing blanks for them.
            #
            # "Already covered from a prior run" is the one legitimate reason
            # to reach the end having attempted nothing, and it is
            # distinguishable: already_uploaded is non-empty. Anything else
            # produced nothing and must not be recorded as finished.
            total_new_issue_successes += new_issue_successes
            fully_stuck, nothing_to_do = _done_mark_blockers(
                new_issue_attempts, new_issue_successes, len(already_uploaded)
            )
            if use_ledger and not args.volume_id:
                if fully_stuck or nothing_to_do:
                    if fully_stuck:
                        reason = "all_new_issues_failed"
                        detail = (
                            f"{new_issue_attempts} new issue(s) attempted, 0 got a cover this run"
                        )
                    else:
                        reason = "volume_yielded_no_issues"
                        detail = (
                            f"volume matched but produced nothing: {len(issues)} issue(s) listed, "
                            f"0 attempted, 0 previously covered"
                        )
                    print(f"  ⚠ not marking done: {detail}.")
                    # Hand it to the retry-backoff rather than just leaving it
                    # to be re-ground every hour. This is the difference
                    # between "gets another chance" and the head-of-line
                    # blockage that took the pipeline down for 27 hours in
                    # September: _record_needs_volume_id stamps attempts and
                    # retry_after, and the main loop skips a target inside its
                    # cooldown BEFORE spending a search call.
                    _record_needs_volume_id(
                        volume_name, publisher_name, target.get("year"), reason, []
                    )
                else:
                    done[_done_key(target)] = _done_entry(issues)
                    _save_done(args.done_file, done)

        except RateLimited as e:
            # Hard stop: ComicVine slammed the door. Continuing would just
            # generate 200 more 420s and burn the rolling window further.
            print(f"  ✗ {e}")
            print("  Stopping run — re-run later with --skip-existing to resume.")
            rate_limited = True
            break
        except Exception as e:
            print(f"  series failed: {_safe_error(e)}")
            # fall through to per-volume sleep below

        # Sleep BETWEEN volumes regardless of success/failure. The skip path
        # (no match found) still consumed a search call, which counts against
        # the rate window. Without this sleep, width-mode mass-skipping would
        # blow the budget in seconds.
        time.sleep(max(0.0, args.vol_sleep))

    ledger_note = (
        f" | skipped {skipped_done} already-done (ledger), {len(done)} total in {args.done_file}"
        if use_ledger else ""
    )
    if use_backoff:
        ledger_note += (
            f" | skipped {skipped_backoff} in retry-backoff, "
            f"{len(NEEDS_VOLUME_ID_PRIOR)} total in {args.needs_volume_id_out}"
        )
    if rate_limited:
        print(
            f"\nPartial run. Counters: "
            f"search={REQUEST_COUNTER['search']} "
            f"volume={REQUEST_COUNTER['volume']} "
            f"issues={REQUEST_COUNTER['issues']}{ledger_note}"
        )
    else:
        print(
            f"\nFinished cleanly. Counters: "
            f"search={REQUEST_COUNTER['search']} "
            f"volume={REQUEST_COUNTER['volume']} "
            f"issues={REQUEST_COUNTER['issues']}{ledger_note}"
        )

    if not args.dry_run:
        with open(CSV_PATH, "w", newline="", encoding="utf-8") as f:
            writer = csv.DictWriter(
                f,
                fieldnames=[
                    "source",
                    "source_issue_url",
                    "external_issue_id",
                    "comicvine_volume_id",
                    "series_year",
                    "series_title",
                    "series_gcd_id",
                    "gcd_issue_id",
                    "match_confidence",
                    "issue_title",
                    "issue_number",
                    "publisher",
                    "cover_date",
                    "in_store_date",
                    "description",
                    "original_cover_url",
                    "storage_path",
                ],
            )
            writer.writeheader()
            writer.writerows(uploaded_rows)

    print(
        f"\nDone. Upserted {len(uploaded_rows)} issue rows total "
        f"({total_new_issue_successes} newly covered, "
        f"{len(uploaded_rows) - total_new_issue_successes} already had a cover and were re-upserted)."
    )
    if not args.dry_run:
        print(f"CSV written to {CSV_PATH}")

    # Also write when nothing new failed this run: the run may have
    # bootstrapped cooldown windows onto legacy records, or resolved targets
    # that should now leave the backlog. Without this, a clean run would throw
    # both away and the same targets would be re-attempted next hour.
    if NEEDS_VOLUME_ID or RESOLVED_THIS_RUN or backlog_bootstrapped:
        write_needs_volume_id(args.needs_volume_id_out)


if __name__ == "__main__":
    main()
