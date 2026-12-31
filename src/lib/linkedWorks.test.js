import test from "node:test";
import assert from "node:assert/strict";

import { insertLinkedWorks, loadLinkedWorks } from "./linkedWorks.js";

const leiaTrade = { gcd_id: 93592, title: "Star Wars: Princess Leia" };
const leiaRun = { gcd_id: 86986, title: "Princess Leia", issue_count_cached: 5 };

test("the run a trade collects goes just ahead of the trade, once", () => {
  const rows = [leiaTrade, { gcd_id: 143845, title: "Star Wars: Age of Rebellion - Princess Leia" }, { gcd_id: 999, title: "Star Wars: Princess Leia TPB 2" }];
  const works = new Map([[93592, leiaRun], [999, leiaRun]]);
  const out = insertLinkedWorks(rows, works, (work) => ({ ...work, shaped: true }), (edition) => ({ from: edition.title }));
  assert.deepEqual(out.map((row) => row.gcd_id), [86986, 93592, 143845, 999]);
  assert.equal(out[0].shaped, true);
  assert.equal(out[0].from, "Star Wars: Princess Leia");
});

test("nothing changes with no linked runs", () => {
  const rows = [leiaTrade];
  assert.equal(insertLinkedWorks(rows, new Map()), rows);
});

function fakeSupabase({ links, works }) {
  const calls = [];
  return {
    calls,
    from(table) {
      const filters = {};
      const chain = {
        select() { return chain; },
        eq(column, value) { filters[column] = value; return chain; },
        in(column, values) {
          filters[column] = values;
          calls.push({ table, filters: { ...filters } });
          const data = table === "series_editions"
            ? links.filter((link) => values.includes(link.edition_gcd_id) && (filters.role == null || link.role === filters.role))
            : works.filter((work) => values.includes(work.gcd_id));
          return Promise.resolve({ data, error: null });
        },
      };
      return chain;
    },
  };
}

test("loads only collected runs that the results don't already hold", async () => {
  const supabase = fakeSupabase({
    links: [
      { edition_gcd_id: 93592, work_gcd_id: 86986, role: "collected" },
      { edition_gcd_id: 5, work_gcd_id: 6, role: "collected" },
      { edition_gcd_id: 7, work_gcd_id: 8, role: "special" },
    ],
    works: [leiaRun, { gcd_id: 6, title: "Already here" }, { gcd_id: 8, title: "Special" }],
  });
  const found = await loadLinkedWorks(supabase, [leiaTrade, { gcd_id: 5 }, { gcd_id: 6 }, { gcd_id: 7 }]);
  assert.deepEqual([...found.entries()].map(([edition, work]) => [edition, work.gcd_id]), [[93592, 86986]]);
});

test("no query when there is nothing to look up", async () => {
  const supabase = fakeSupabase({ links: [], works: [] });
  assert.equal((await loadLinkedWorks(supabase, [])).size, 0);
  assert.equal(supabase.calls.length, 0);
});
