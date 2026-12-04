import { test } from "node:test";
import assert from "node:assert/strict";
import { addsToLibrary, bestBarcode, fullBarcode, pickBarcodeIssue, titlesAgree } from "./requestBarcode.js";

test("only a read with its 5-digit add-on names a book", () => {
  assert.equal(fullBarcode("76156801202600111"), "76156801202600111", "Hellboy / Stranger Things FCBD 2024, as GCD stores it");
  assert.equal(fullBarcode("076156801202600111"), "76156801202600111", "an EAN-13 read drops its leading zero");
  assert.equal(fullBarcode("7 61568 01202 6 00111"), "76156801202600111", "spaces from a typed code");
  assert.equal(fullBarcode("761568012026"), null, "main code only: the whole run shares it");
  assert.equal(fullBarcode("07148602199511"), null, "2-digit newsstand add-on repeats across books");
  assert.equal(fullBarcode("076156801202600000"), null, "all-zero add-on is a printer placeholder");
  assert.equal(fullBarcode(""), null);
  assert.equal(fullBarcode(null), null);
});

test("the best read is the first full one", () => {
  assert.equal(bestBarcode(["761568012026", "076156801202600111"]), "76156801202600111");
  assert.equal(bestBarcode(["761568012026"]), null);
  assert.equal(bestBarcode([]), null);
});

test("request titles and GCD names agree on a distinctive word", () => {
  assert.ok(titlesAgree("Hellboy (Free Comic Book Day) / Stranger Things", "Free Comic Book Day 2024: General [Hellboy / Stranger Things]"));
  assert.ok(titlesAgree("Heroes Return: The Invincible Iron Man", "Iron Man"));
  assert.ok(titlesAgree("Uncanny x-men vol.5", "Uncanny X-Men"));
  assert.ok(titlesAgree("Free Comic Book Day: Critical Role The Mighty Nein Origins / Black Hammer", "Free Comic Book Day 2025: General [Critical Role / Black Hammer]"));
  assert.ok(!titlesAgree("Free Comic Book Day", "Free Comic Book Day 2024: General [Hellboy / Stranger Things]"), "filler words alone prove nothing");
  assert.ok(!titlesAgree("Spawn", "Batman"));
  assert.ok(!titlesAgree("", "Batman"));
});

test("exactly one issue with an agreeing title resolves; anything else waits for a person", () => {
  const request = { title: "Star Wars: Episode I - Queen Amidala", issue_number: "1" };
  assert.deepEqual(pickBarcodeIssue(request, [{ gcd_issue_id: 250941, series_name: "Star Wars: Episode I - Queen Amidala" }]), { gcdIssueId: 250941 });
  assert.deepEqual(pickBarcodeIssue(request, []), { reason: "not_on_file" });
  assert.deepEqual(pickBarcodeIssue({ title: "Uncanny X-men vol.5" }, [
    { gcd_issue_id: 1918109, series_name: "Uncanny X-Men" },
    { gcd_issue_id: 2196173, series_name: "Uncanny X-Men" },
  ]), { reason: "shared_barcode" }, "two GCD records carry the same barcode");
  assert.deepEqual(pickBarcodeIssue(request, [
    { gcd_issue_id: 250941, series_name: "Star Wars: Episode I - Queen Amidala" },
    { gcd_issue_id: 250941, series_name: "Star Wars: Episode I - Queen Amidala" },
  ]), { gcdIssueId: 250941 }, "the same issue from both tables is one hit");
  assert.deepEqual(pickBarcodeIssue({ title: "Spawn" }, [{ gcd_issue_id: 1, series_name: "Batman" }]), { reason: "title_disagrees" });
});

test("only books scanned in hand go into the library", () => {
  assert.ok(addsToLibrary({ source: "scan" }));
  assert.ok(addsToLibrary({ source: "barcode" }));
  for (const source of ["search", "no_results", "direct", undefined]) assert.ok(!addsToLibrary({ source }));
});
