// Integration tests for the organization-scoped glossary API (see
// lib/glossary.test.ts for the pure-logic unit tests). This spins up a real
// `next dev` server and hits it over HTTP with forged session cookies. All
// rows are prefixed "__itest_" and deleted in `after`, but this still runs
// real writes against a real Postgres -- it MUST run against a dedicated
// test database, never DATABASE_URL (dev/prod). See README.md "Tests".
//
// Run with: node --env-file=.env --test test/glossary-flow.integration.test.ts
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { Client } from "pg";
import ExcelJS from "exceljs";
import { readUploadRows } from "../lib/glossary-excel.ts";

const PORT = 39217;
const BASE_URL = `http://localhost:${PORT}`;
const SESSION_SECRET = process.env.SESSION_SECRET;
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

if (!TEST_DATABASE_URL) {
  throw new Error("TEST_DATABASE_URL is required for integration tests. Refusing to write to DATABASE_URL.");
}
if (!SESSION_SECRET) {
  throw new Error("SESSION_SECRET must be set -- run with `node --env-file=.env --test test/glossary-flow.integration.test.ts`");
}

function sessionCookie(userId: number): string {
  const sig = createHmac("sha256", SESSION_SECRET as string).update(String(userId)).digest("hex");
  return `session=${userId}.${sig}`;
}

let server: ChildProcessWithoutNullStreams;
let serverOutput = "";
let db: Client;
const testUserIds: number[] = [];
const testTerms: string[] = [];

async function orgId(code: string): Promise<number> {
  const { rows } = await db.query(`SELECT id FROM "Organization" WHERE code = $1`, [code]);
  return rows[0].id as number;
}

async function createUser(role: string, organizationId?: number): Promise<{ id: number }> {
  const username = `__itest_${role}_${randomUUID()}`;
  const { rows } = await db.query(
    `INSERT INTO "User" (username, "passwordHash", role, "organizationId", "updatedAt") VALUES ($1, $2, $3, $4, now()) RETURNING id`,
    [username, "unused", role, organizationId ?? null]
  );
  const id = rows[0].id as number;
  testUserIds.push(id);
  return { id };
}

async function waitForServer(timeoutMs = 45000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await fetch(`${BASE_URL}/login`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  throw new Error(`dev server did not become ready in time. Output so far:\n${serverOutput}`);
}

before(async () => {
  db = new Client({ connectionString: TEST_DATABASE_URL });
  await db.connect();

  // lib/prisma.ts (the app's own DB client) only ever reads DATABASE_URL --
  // override it here so the server under test writes to TEST_DATABASE_URL too,
  // regardless of whatever DATABASE_URL is set to in the parent environment.
  server = spawn("npx", ["--no-install", "next", "dev", "-p", String(PORT)], {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
  });
  server.stdout.on("data", (d) => (serverOutput += d.toString()));
  server.stderr.on("data", (d) => (serverOutput += d.toString()));
  await waitForServer();
});

after(async () => {
  if (testTerms.length) {
    await db.query(`DELETE FROM "Glossary" WHERE korean = ANY($1)`, [testTerms]);
  }
  if (testUserIds.length) {
    await db.query(`DELETE FROM "User" WHERE id = ANY($1)`, [testUserIds]);
  }
  await db.end();
  server.kill();
});

// ---- Excel upload (template / preview / apply) ----

type Cells = [string, string, string?, string?, string?];

async function xlsx(rows: Cells[]): Promise<Blob> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("용어집");
  ws.addRow(["한국어 용어", "영어 번역", "분류", "다른 표기", "사용 메모"]);
  for (const r of rows) ws.addRow(r);
  return new Blob([await wb.xlsx.writeBuffer()]);
}

function itestTerm(): string {
  const korean = `__itest_term_${randomUUID()}`;
  testTerms.push(korean);
  return korean;
}

async function upload(path: "preview" | "apply", userId: number, file: Blob, decisions: Record<string, string> = {}) {
  const form = new FormData();
  form.set("file", file, "upload.xlsx");
  form.set("decisions", JSON.stringify(decisions));
  const res = await fetch(`${BASE_URL}/api/glossary/import/${path}`, {
    method: "POST",
    headers: { Cookie: sessionCookie(userId) },
    body: form,
  });
  return { status: res.status, body: await res.json() };
}

async function insertTerm(korean: string, english: string, aliases = "") {
  const { rows } = await db.query(
    `INSERT INTO "Glossary" (korean, english, aliases, status, source, "updatedAt") VALUES ($1, $2, $3, 'approved', 'user', now()) RETURNING id`,
    [korean, english, aliases]
  );
  return rows[0].id as number;
}

async function glossaryRow(korean: string) {
  const { rows } = await db.query(`SELECT english, aliases, type, status, source FROM "Glossary" WHERE korean = $1`, [korean]);
  return rows[0];
}

test("template: any user downloads the xlsx; anonymous gets 401", async () => {
  const user = await createUser("user");
  const res = await fetch(`${BASE_URL}/api/glossary/template`, { headers: { Cookie: sessionCookie(user.id) } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition") || "", /glossary_template\.xlsx/);
  const rows = await readUploadRows(Buffer.from(await res.arrayBuffer()));
  assert.equal(rows.length, 3);

  const anon = await fetch(`${BASE_URL}/api/glossary/template`);
  assert.equal(anon.status, 401);
});

test("preview: buckets rows and writes nothing", async () => {
  const editor = await createUser("editor");
  const fresh = itestTerm();
  const existing = itestTerm();
  await insertTerm(existing, "Old");

  const { status, body } = await upload("preview", editor.id, await xlsx([[fresh, "New"], [existing, "Changed"], [itestTerm(), ""]]));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.canApply, true);
  assert.deepEqual(body.preview.newRows.map((r: { korean: string }) => r.korean), [fresh]);
  assert.deepEqual(body.preview.overlaps.map((o: { row: { korean: string } }) => o.row.korean), [existing]);
  assert.equal(body.preview.problems.length, 1);
  assert.equal(await glossaryRow(fresh), undefined);
  assert.equal((await glossaryRow(existing)).english, "Old");
});

test("preview: an unreadable file is a 400 with its error code", async () => {
  const editor = await createUser("editor");
  const { status, body } = await upload("preview", editor.id, new Blob(["not a zip"]));
  assert.equal(status, 400);
  assert.equal(body.error, "unreadable");
});

test("apply (reviewer): adds new terms approved, keeps overlaps by default", async () => {
  const editor = await createUser("editor");
  const fresh = itestTerm();
  const existing = itestTerm();
  await insertTerm(existing, "Old");

  const { status, body } = await upload("apply", editor.id, await xlsx([[fresh, "New"], [existing, "Changed"], [itestTerm(), ""]]));
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.mode, "applied");
  assert.deepEqual(body.counts, { added: 1, replaced: 0, kept: 1, excluded: 1 });
  assert.deepEqual(await glossaryRow(fresh), { english: "New", aliases: "", type: "General", status: "approved", source: "excel" });
  assert.equal((await glossaryRow(existing)).english, "Old");
});

test("apply (reviewer): replace updates english and keeps aliases the file left blank", async () => {
  const editor = await createUser("editor");
  const existing = itestTerm();
  const id = await insertTerm(existing, "Old", "기존표기");

  const { body } = await upload("apply", editor.id, await xlsx([[existing, "Changed"]]), { [`${id}:${existing}`]: "replace" });
  assert.deepEqual(body.counts, { added: 0, replaced: 1, kept: 0, excluded: 0 });
  const after = await glossaryRow(existing);
  assert.equal(after.english, "Changed");
  assert.equal(after.aliases, "기존표기");
});

test("apply (reviewer): a term added after preview is kept, not overwritten", async () => {
  const editor = await createUser("editor");
  const korean = itestTerm();
  const file = await xlsx([[korean, "From file"]]);
  const preview = await upload("preview", editor.id, file);
  assert.equal(preview.body.preview.newRows.length, 1);

  await insertTerm(korean, "Approved meanwhile");
  const { body } = await upload("apply", editor.id, file);
  assert.deepEqual(body.counts, { added: 0, replaced: 0, kept: 1, excluded: 0 });
  assert.equal((await glossaryRow(korean)).english, "Approved meanwhile");
});

test("apply (user): only creates pending suggestions, deduped per user on re-upload", async () => {
  const user = await createUser("user");
  const fresh = itestTerm();
  const existing = itestTerm();
  const id = await insertTerm(existing, "Old");
  const file = await xlsx([[fresh, "New"], [existing, "Changed"]]);

  const first = await upload("apply", user.id, file, { [`${id}:${existing}`]: "replace" });
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual(first.body, { ok: true, mode: "suggested", counts: { suggested: 2, excluded: 0 } });
  await upload("apply", user.id, file);

  assert.equal(await glossaryRow(fresh), undefined);
  assert.equal((await glossaryRow(existing)).english, "Old");
  const { rows } = await db.query(
    `SELECT korean, source, status FROM "GlossarySuggestion" WHERE "userId" = $1 ORDER BY korean`,
    [user.id]
  );
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.source === "excel" && r.status === "pending"));
});

// ---- Organization-scoped glossary CRUD / review / types ----

async function api(userId: number, method: string, path: string, body?: unknown) {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Cookie: sessionCookie(userId) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

async function termRow(korean: string) {
  const { rows } = await db.query(
    `SELECT id, english, status, essential, "approvedSnapshot" FROM "Glossary" WHERE korean = $1`,
    [korean]
  );
  return rows[0];
}

const newBody = (organizationId: number, korean: string, extra: Record<string, unknown> = {}) => ({
  organizationId,
  korean,
  english: "Eng",
  type: "General",
  ...extra,
});

test("org_reviewer creates pending non-essential term in own org; essential flag ignored", async () => {
  const org = await orgId("org01");
  const u = await createUser("org_reviewer", org);
  const korean = itestTerm();
  const res = await api(u.id, "POST", "/api/glossary", newBody(org, korean, { essential: true }));
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const row = await termRow(korean);
  assert.equal(row.status, "pending");
  assert.equal(row.essential, false);
});

test("org_reviewer cannot create in another org, common, or reference", async () => {
  const u = await createUser("org_reviewer", await orgId("org01"));
  for (const code of ["org02", "common", "reference"]) {
    const korean = itestTerm();
    const res = await api(u.id, "POST", "/api/glossary", newBody(await orgId(code), korean));
    assert.equal(res.status, 403, code);
    assert.equal(await termRow(korean), undefined);
  }
});

test("anonymous is 401; org_user cannot create, edit, or delete", async () => {
  const org = await orgId("org01");
  const u = await createUser("org_user", org);
  assert.equal((await api(u.id, "POST", "/api/glossary", newBody(org, itestTerm()))).status, 403);

  const { rows } = await db.query(
    `INSERT INTO "Glossary" (korean, english, status, "organizationId", "updatedAt") VALUES ($1, 'Old', 'approved', $2, now()) RETURNING id`,
    [itestTerm(), org]
  );
  const id = rows[0].id;
  assert.equal((await api(u.id, "PATCH", `/api/glossary/${id}`, { english: "X" })).status, 403);
  assert.equal((await api(u.id, "DELETE", `/api/glossary/${id}`)).status, 403);
  assert.equal((await fetch(`${BASE_URL}/api/glossary`)).status, 401);
});

test("org_reviewer editing an approved term snapshots it; reviewer reject restores it", async () => {
  const org = await orgId("org01");
  const reviewer = await createUser("reviewer");
  const orgRev = await createUser("org_reviewer", org);
  const korean = itestTerm();
  const created = await api(reviewer.id, "POST", "/api/glossary", newBody(org, korean, { english: "Original" }));
  assert.equal(created.status, 201);
  assert.equal(created.body.term.status, "approved");
  const id = created.body.term.id;

  const edit = await api(orgRev.id, "PATCH", `/api/glossary/${id}`, { english: "Changed", essential: true });
  assert.equal(edit.status, 200, JSON.stringify(edit.body));
  let row = await termRow(korean);
  assert.equal(row.status, "pending");
  assert.equal(row.essential, false);
  assert.equal(row.english, "Changed");
  assert.equal(row.approvedSnapshot.english, "Original");

  assert.equal((await api(orgRev.id, "POST", `/api/glossary/${id}/review`, { action: "reject" })).status, 403);
  const rev = await api(reviewer.id, "POST", `/api/glossary/${id}/review`, { action: "reject" });
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  row = await termRow(korean);
  assert.equal(row.english, "Original");
  assert.equal(row.status, "approved");
  const { rows } = await db.query(`SELECT "approvedSnapshot" IS NULL AS sql_null FROM "Glossary" WHERE id = $1`, [id]);
  assert.equal(rows[0].sql_null, true);
});

test("org_reviewer cannot edit an essential org term", async () => {
  const org = await orgId("org01");
  const reviewer = await createUser("reviewer");
  const orgRev = await createUser("org_reviewer", org);
  const created = await api(reviewer.id, "POST", "/api/glossary", newBody(org, itestTerm(), { essential: true }));
  assert.equal(created.body.term.essential, true);
  assert.equal((await api(orgRev.id, "PATCH", `/api/glossary/${created.body.term.id}`, { english: "X" })).status, 403);
  assert.equal((await api(orgRev.id, "DELETE", `/api/glossary/${created.body.term.id}`)).status, 403);
});

test("common book forces essential=true on create and PATCH; delete removes the row", async () => {
  const reviewer = await createUser("reviewer");
  const korean = itestTerm();
  const created = await api(reviewer.id, "POST", "/api/glossary", newBody(await orgId("common"), korean, { essential: false }));
  assert.equal(created.status, 201);
  assert.equal(created.body.term.essential, true);
  const id = created.body.term.id;
  assert.equal((await api(reviewer.id, "PATCH", `/api/glossary/${id}`, { english: "Edited", essential: false })).status, 200);
  assert.equal((await termRow(korean)).essential, true);
  assert.equal((await api(reviewer.id, "DELETE", `/api/glossary/${id}`)).status, 200);
  assert.equal(await termRow(korean), undefined);
  assert.equal((await api(reviewer.id, "DELETE", `/api/glossary/${id}`)).status, 404);
});

test("reference book is read-only, even for reviewer", async () => {
  const reviewer = await createUser("reviewer");
  assert.equal((await api(reviewer.id, "POST", "/api/glossary", newBody(await orgId("reference"), itestTerm()))).status, 403);
});

test("reviewer approve of non-pending is 409 not_pending; pending approve works", async () => {
  const org = await orgId("org01");
  const reviewer = await createUser("reviewer");
  const orgRev = await createUser("org_reviewer", org);
  const approved = await api(reviewer.id, "POST", "/api/glossary", newBody(org, itestTerm()));
  const res = await api(reviewer.id, "POST", `/api/glossary/${approved.body.term.id}/review`, { action: "approve" });
  assert.equal(res.status, 409);
  assert.equal(res.body.error, "not_pending");

  const pendingKo = itestTerm();
  const pending = await api(orgRev.id, "POST", "/api/glossary", newBody(org, pendingKo));
  assert.equal((await api(reviewer.id, "POST", `/api/glossary/${pending.body.term.id}/review`, { action: "approve" })).status, 200);
  assert.equal((await termRow(pendingKo)).status, "approved");
});

test("Internal without description is 400 missing_description; unknown type is 400; PATCH validates merged result", async () => {
  const org = await orgId("org01");
  const reviewer = await createUser("reviewer");
  const korean = itestTerm();
  const res = await api(reviewer.id, "POST", "/api/glossary", newBody(org, korean, { type: "Internal" }));
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "missing_description");
  assert.equal((await api(reviewer.id, "POST", "/api/glossary", newBody(org, korean, { type: "Nope" }))).body.error, "unknown_type");

  const ok = await api(reviewer.id, "POST", "/api/glossary", newBody(org, korean, { type: "Internal", description: "설명" }));
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const bad = await api(reviewer.id, "PATCH", `/api/glossary/${ok.body.term.id}`, { description: null });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "missing_description");
});

test("same korean in two different org books is allowed; twice in one book is 409", async () => {
  const reviewer = await createUser("reviewer");
  const korean = itestTerm();
  assert.equal((await api(reviewer.id, "POST", "/api/glossary", newBody(await orgId("org01"), korean))).status, 201);
  assert.equal((await api(reviewer.id, "POST", "/api/glossary", newBody(await orgId("org02"), korean))).status, 201);
  assert.equal((await api(reviewer.id, "POST", "/api/glossary", newBody(await orgId("org01"), korean))).status, 409);
});

test("org_user list hides status and approvedSnapshot; other org's book is 403; default is common+reference+own", async () => {
  const org1 = await orgId("org01");
  const org2 = await orgId("org02");
  const reviewer = await createUser("reviewer");
  const u = await createUser("org_user", org1);
  const own = itestTerm();
  const other = itestTerm();
  await api(reviewer.id, "POST", "/api/glossary", newBody(org1, own));
  await api(reviewer.id, "POST", "/api/glossary", newBody(org2, other));

  const res = await api(u.id, "GET", `/api/glossary?organizationId=${org1}&q=${encodeURIComponent(own)}`);
  assert.equal(res.status, 200);
  assert.equal(res.body.terms.length, 1);
  assert.equal("status" in res.body.terms[0], false);
  assert.equal("approvedSnapshot" in res.body.terms[0], false);
  assert.equal(res.body.terms[0].organization.id, org1);

  assert.equal((await api(u.id, "GET", `/api/glossary?organizationId=${org2}`)).status, 403);
  const all = await api(u.id, "GET", "/api/glossary");
  const koreans = all.body.terms.map((t: { korean: string }) => t.korean);
  assert.ok(koreans.includes(own));
  assert.ok(!koreans.includes(other));

  const rev = await api(reviewer.id, "GET", "/api/glossary?q=__itest_term_&status=approved");
  assert.ok(rev.body.terms.some((t: { korean: string; status: string }) => t.korean === other && t.status === "approved"));
});

test("types: org_user can list; only reviewer can add; duplicate value is 409; organizations listed", async () => {
  const u = await createUser("org_user", await orgId("org01"));
  const reviewer = await createUser("reviewer");
  const list = await api(u.id, "GET", "/api/glossary/types");
  assert.equal(list.status, 200);
  assert.ok(list.body.types.length >= 9);

  const value = `__itest_type_${randomUUID().slice(0, 8)}`;
  assert.equal((await api(u.id, "POST", "/api/glossary/types", { value, label: value })).status, 403);
  try {
    assert.equal((await api(reviewer.id, "POST", "/api/glossary/types", { value, label: value })).status, 201);
    assert.equal((await api(reviewer.id, "POST", "/api/glossary/types", { value, label: `${value}-2` })).status, 409);
    assert.equal((await api(reviewer.id, "POST", "/api/glossary/types", { value: `${value}x`, label: value })).status, 409);
  } finally {
    await db.query(`DELETE FROM "GlossaryType" WHERE value LIKE '\\_\\_itest\\_type\\_%'`);
  }

  const orgs = await api(u.id, "GET", "/api/organizations");
  assert.equal(orgs.status, 200);
  assert.equal(orgs.body.organizations[0].code, "common");
});

test("PATCH: blank english is 400 missing_fields; empty or essential-only org_reviewer patch is 400 empty_patch; row unchanged", async () => {
  const org = await orgId("org01");
  const reviewer = await createUser("reviewer");
  const orgRev = await createUser("org_reviewer", org);
  const korean = itestTerm();
  const created = await api(reviewer.id, "POST", "/api/glossary", newBody(org, korean, { english: "Keep" }));
  const id = created.body.term.id;

  const blank = await api(orgRev.id, "PATCH", `/api/glossary/${id}`, { english: "   " });
  assert.equal(blank.status, 400);
  assert.equal(blank.body.error, "missing_fields");
  for (const body of [{}, { essential: true }, { bogus: 1 }]) {
    const res = await api(orgRev.id, "PATCH", `/api/glossary/${id}`, body);
    assert.equal(res.status, 400, JSON.stringify(body));
    assert.equal(res.body.error, "empty_patch");
  }
  const row = await termRow(korean);
  assert.equal(row.english, "Keep");
  assert.equal(row.status, "approved");
  assert.equal(row.approvedSnapshot, null);
});
