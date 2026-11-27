import { test } from "node:test";
import assert from "node:assert/strict";
import { findChoiceSpans, findTermSpans, replaceTerm } from "./term-swap.ts";

test("case-insensitive match keeps canonical term", () => {
  assert.deepEqual(findTermSpans("the central executive committee met", ["Central Executive Committee"]), [
    { start: 4, end: 31, term: "Central Executive Committee" },
  ]);
});

test("longer term wins over contained term", () => {
  const s = findTermSpans("Central Executive Committee and Committee", ["Committee", "Central Executive Committee"]);
  assert.deepEqual(
    s.map((x) => x.term),
    ["Central Executive Committee", "Committee"],
  );
});

test("in-word hits are skipped", () => {
  assert.deepEqual(findTermSpans("Committees", ["Committee"]), []);
});

test("blank terms are ignored", () => {
  assert.deepEqual(findTermSpans("anything", ["", "  "]), []);
});

test("swap all occurrences and back", () => {
  const t = "Freshmen Orientation starts. See Freshmen Orientation.";
  const b = replaceTerm(t, ["Freshmen Orientation"], "Freshmen Orientation", "New Student Orientation");
  assert.equal(b, "New Student Orientation starts. See New Student Orientation.");
  assert.equal(replaceTerm(b, ["New Student Orientation"], "New Student Orientation", "Freshmen Orientation"), t);
});

test("swap to a superset rendering does not double-replace", () => {
  assert.equal(replaceTerm("Orientation day", ["Orientation"], "Orientation", "Freshmen Orientation"), "Freshmen Orientation day");
});

test("other glossary renderings block a contained toggle term", () => {
  const text = "The Central Executive Committee and the Committee met.";
  const spans = findChoiceSpans(text, ["Committee"], ["Central Executive Committee"]);
  assert.deepEqual(spans, [{ start: 40, end: 49, term: "Committee" }]);
  assert.equal(
    replaceTerm(text, ["Committee", "Central Executive Committee"], "Committee", "Commission"),
    "The Central Executive Committee and the Commission met.",
  );
});

test("other terms are untouched", () => {
  assert.equal(replaceTerm("SPARCS and VOK", ["SPARCS", "VOK"], "VOK", "Voice of KAIST"), "SPARCS and Voice of KAIST");
});
