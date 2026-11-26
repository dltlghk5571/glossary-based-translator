import { test } from "node:test";
import assert from "node:assert/strict";
import { ROLES, validateMembership, wouldRemoveLastAdmin, isReviewer, canCreateIn, canWriteTerm, canUpload, canAddFromTranslation, visibleBookFilter } from "./permissions.ts";

const own = { organizationId: 5, bookKind: "org", essential: false } as const;
test("org_reviewer writes own non-essential org term only", () => {
  const a = { role: "org_reviewer", organizationId: 5 };
  assert.equal(canWriteTerm(a, own), true);
  assert.equal(canWriteTerm(a, { ...own, essential: true }), false);
  assert.equal(canWriteTerm(a, { ...own, organizationId: 6 }), false);
  assert.equal(canWriteTerm(a, { organizationId: 1, bookKind: "common", essential: true }), false);
});
test("nobody writes reference terms, reviewer writes common and any org", () => {
  const ref = { organizationId: 2, bookKind: "reference", essential: false } as const;
  for (const role of ROLES) assert.equal(canWriteTerm({ role, organizationId: null }, ref), false);
  const r = { role: "reviewer", organizationId: null };
  assert.equal(canWriteTerm(r, { organizationId: 1, bookKind: "common", essential: true }), true);
  assert.equal(canWriteTerm(r, { ...own, essential: true }), true);
});
test("org_user cannot write, create or upload", () => {
  const a = { role: "org_user", organizationId: 5 };
  assert.equal(canWriteTerm(a, own), false);
  assert.equal(canCreateIn(a, { id: 5, kind: "org" }), false);
  assert.equal(canUpload(a), false);
  assert.equal(canAddFromTranslation(a), true);
});
test("canCreateIn: org_reviewer only own org book; reviewer common/org but not reference", () => {
  assert.equal(canCreateIn({ role: "org_reviewer", organizationId: 5 }, { id: 5, kind: "org" }), true);
  assert.equal(canCreateIn({ role: "org_reviewer", organizationId: 5 }, { id: 6, kind: "org" }), false);
  assert.equal(canCreateIn({ role: "reviewer", organizationId: null }, { id: 1, kind: "common" }), true);
  assert.equal(canCreateIn({ role: "admin", organizationId: null }, { id: 2, kind: "reference" }), false);
});
test("no organization means no add-from-translation", () => {
  assert.equal(canAddFromTranslation({ role: "org_user", organizationId: null }), false);
  assert.equal(canAddFromTranslation({ role: "reviewer", organizationId: null }), false);
});
test("unknown role and null actor get nothing", () => {
  assert.equal(isReviewer(null), false);
  assert.equal(canUpload({ role: "editor", organizationId: null }), false);
});
test("visibleBookFilter", () => {
  assert.deepEqual(visibleBookFilter({ role: "admin", organizationId: null }), { all: true });
  assert.deepEqual(visibleBookFilter({ role: "org_user", organizationId: 5 }), { organizationIds: "own", kinds: ["common", "reference", "org"] });
});

test("validateMembership: role/organization rule", () => {
  assert.equal(validateMembership("editor", null), "invalid_role");
  assert.equal(validateMembership("org_user", null), "organization_required");
  assert.equal(validateMembership("org_reviewer", { kind: "common" }), "organization_required");
  assert.equal(validateMembership("org_user", { kind: "org" }), null);
  assert.equal(validateMembership("reviewer", null), null);
  assert.equal(validateMembership("admin", { kind: "org" }), null);
});

test("wouldRemoveLastAdmin: only when demoting an admin with no other active admin", () => {
  assert.equal(wouldRemoveLastAdmin("admin", "reviewer", 0), true);
  assert.equal(wouldRemoveLastAdmin("admin", "reviewer", 1), false);
  assert.equal(wouldRemoveLastAdmin("admin", "admin", 0), false);
  assert.equal(wouldRemoveLastAdmin("reviewer", "org_user", 0), false);
});
