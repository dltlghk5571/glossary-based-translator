import { test } from "node:test";
import assert from "node:assert/strict";
import { applyEdit, applyReview, validateTermInput, newTermStatus } from "./glossary-rules.ts";
import type { TermState, Snapshot } from "./glossary-rules.ts";

const approved: TermState = { english: "Student Council", type: "Organization", aliases: "", usageNote: "", description: null,
  status: "approved", essential: false, approvedSnapshot: null };

test("newTermStatus", () => {
  assert.equal(newTermStatus("admin"), "approved");
  assert.equal(newTermStatus("reviewer"), "approved");
  assert.equal(newTermStatus("org_reviewer"), "pending");
  assert.equal(newTermStatus("org_user"), "pending");
});
test("org edit of approved term snapshots it and goes pending", () => {
  const out = applyEdit(approved, { english: "Student Union" }, "org_reviewer");
  assert.equal(out.status, "pending");
  assert.deepEqual(out.approvedSnapshot, { english: "Student Council", type: "Organization", aliases: "", usageNote: "", description: null });
  assert.equal(out.english, "Student Union");
});
test("second org edit keeps the first snapshot; reject restores the originally approved text", () => {
  const first = { ...approved, ...applyEdit(approved, { english: "A" }, "org_reviewer") } as TermState;
  const second = { ...first, ...applyEdit(first, { english: "B" }, "org_reviewer") } as TermState;
  assert.equal(second.approvedSnapshot!.english, "Student Council");
  const rejected = applyReview(second, "reject");
  assert.equal(rejected.english, "Student Council");
  assert.equal(rejected.status, "approved");
  assert.equal(rejected.approvedSnapshot, null);
});
test("reject of a never-approved term marks it rejected", () => {
  assert.deepEqual(applyReview({ ...approved, status: "pending" }, "reject"), { status: "rejected" });
});
test("approve clears the snapshot", () => {
  const out = applyReview({ ...approved, status: "pending", approvedSnapshot: { ...approved } as Snapshot }, "approve");
  assert.deepEqual(out, { status: "approved", approvedSnapshot: null });
});
test("reviewer edit keeps status", () => {
  const out = applyEdit(approved, { english: "X" }, "reviewer");
  assert.equal("status" in out, false);
  assert.equal(out.english, "X");
});
test("org edit of a rejected term brings it back to pending", () => {
  const out = applyEdit({ ...approved, status: "rejected" }, { english: "X" }, "org_reviewer");
  assert.equal(out.status, "pending");
  assert.equal("approvedSnapshot" in out, false);
});
test("validateTermInput", () => {
  const types = ["General", "Internal"];
  assert.equal(validateTermInput({ type: "Nope" }, types), "unknown_type");
  assert.equal(validateTermInput({ type: "Internal", description: "  " }, types), "missing_description");
  assert.equal(validateTermInput({ type: "Internal", description: "학생회 내부 행사" }, types), null);
  assert.equal(validateTermInput({ type: "General" }, types), null);
});
