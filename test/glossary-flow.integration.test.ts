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

type Cells = string[]; // 한국어, 영어, 분류, 다른 표기, 사용 메모, 설명, 필수

async function xlsx(rows: Cells[]): Promise<Blob> {
  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet("용어집");
  ws.addRow(["한국어 용어", "영어 번역", "분류", "다른 표기", "사용 메모", "설명", "필수"]);
  for (const r of rows) ws.addRow(r);
  return new Blob([await wb.xlsx.writeBuffer()]);
}

function itestTerm(): string {
  const korean = `__itest_term_${randomUUID()}`;
  testTerms.push(korean);
  return korean;
}

async function upload(
  path: "preview" | "apply",
  userId: number,
  file: Blob,
  opts: { decisions?: Record<string, string>; organizationId?: number; descriptions?: Record<string, string> } = {}
) {
  const form = new FormData();
  form.set("file", file, "upload.xlsx");
  form.set("decisions", JSON.stringify(opts.decisions ?? {}));
  if (opts.organizationId !== undefined) form.set("organizationId", String(opts.organizationId));
  if (opts.descriptions) form.set("descriptions", JSON.stringify(opts.descriptions));
  const res = await fetch(`${BASE_URL}/api/glossary/import/${path}`, {
    method: "POST",
    headers: { Cookie: sessionCookie(userId) },
    body: form,
  });
  return { status: res.status, body: await res.json() };
}

async function insertTerm(
  korean: string,
  english: string,
  organizationId: number,
  opts: { aliases?: string; status?: string; essential?: boolean } = {}
) {
  const { rows } = await db.query(
    `INSERT INTO "Glossary" (korean, english, aliases, status, essential, source, "organizationId", "updatedAt") VALUES ($1, $2, $3, $4, $5, 'user', $6, now()) RETURNING id`,
    [korean, english, opts.aliases ?? "", opts.status ?? "approved", opts.essential ?? false, organizationId]
  );
  return rows[0].id as number;
}

async function glossaryRows(korean: string) {
  const { rows } = await db.query(
    `SELECT english, aliases, type, status, source, essential, description, "organizationId", "approvedSnapshot" FROM "Glossary" WHERE korean = $1`,
    [korean]
  );
  return rows;
}
const glossaryRow = async (korean: string) => (await glossaryRows(korean))[0];

test("template: any user downloads the xlsx with 설명 column; anonymous gets 401", async () => {
  const user = await createUser("org_user", await orgId("org01"));
  const res = await fetch(`${BASE_URL}/api/glossary/template`, { headers: { Cookie: sessionCookie(user.id) } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-disposition") || "", /glossary_template\.xlsx/);
  const rows = await readUploadRows(Buffer.from(await res.arrayBuffer()));
  assert.equal(rows.length, 3);

  const anon = await fetch(`${BASE_URL}/api/glossary/template`);
  assert.equal(anon.status, 401);
});

test("upload: anonymous is 401, org_user is 403 on preview and apply", async () => {
  const org = await orgId("org01");
  const u = await createUser("org_user", org);
  const file = await xlsx([[itestTerm(), "X", "일반"]]);
  assert.equal((await upload("preview", u.id, file)).status, 403);
  assert.equal((await upload("apply", u.id, file)).status, 403);
  const form = new FormData();
  form.set("file", file, "upload.xlsx");
  assert.equal((await fetch(`${BASE_URL}/api/glossary/import/apply`, { method: "POST", body: form })).status, 401);
});

test("preview (reviewer): buckets rows against the target book only and writes nothing", async () => {
  const org = await orgId("org01");
  const other = await orgId("org02");
  const reviewer = await createUser("reviewer");
  const fresh = itestTerm();
  const existing = itestTerm();
  const elsewhere = itestTerm();
  await insertTerm(existing, "Old", org);
  await insertTerm(elsewhere, "Other book", other); // same korean in another book is not a collision

  const { status, body } = await upload(
    "preview",
    reviewer.id,
    await xlsx([[fresh, "New", "일반"], [existing, "Changed", "일반"], [elsewhere, "Mine", "일반"], [itestTerm(), "", "일반"]]),
    { organizationId: org }
  );
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.canApply, true);
  assert.deepEqual(body.preview.newRows.map((r: { korean: string }) => r.korean), [fresh, elsewhere]);
  assert.deepEqual(body.preview.overlaps.map((o: { row: { korean: string } }) => o.row.korean), [existing]);
  assert.equal(body.preview.problems.length, 1);
  assert.equal(await glossaryRow(fresh), undefined);
  assert.equal((await glossaryRow(existing)).english, "Old");
});

test("preview: an unreadable file is a 400 with its error code; reviewer needs organizationId", async () => {
  const reviewer = await createUser("reviewer");
  const org = await orgId("org01");
  const bad = await upload("preview", reviewer.id, new Blob(["not a zip"]), { organizationId: org });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, "unreadable");
  const missing = await upload("preview", reviewer.id, await xlsx([[itestTerm(), "X", "일반"]]));
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error, "organization_required");
});

test("upload (reviewer): into common makes approved essential terms; into reference is 403, unknown is 404", async () => {
  const reviewer = await createUser("reviewer");
  const fresh = itestTerm();
  const file = await xlsx([[fresh, "New", "일반"]]);
  const ok = await upload("apply", reviewer.id, file, { organizationId: await orgId("common") });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const row = await glossaryRow(fresh);
  assert.equal(row.status, "approved");
  assert.equal(row.essential, true);
  assert.equal(row.source, "excel");

  assert.equal((await upload("apply", reviewer.id, file, { organizationId: await orgId("reference") })).status, 403);
  assert.equal((await upload("apply", reviewer.id, file, { organizationId: 999999999 })).status, 404);
});

test("upload (reviewer): into an org book creates approved non-essential; replace keeps status", async () => {
  const org = await orgId("org01");
  const reviewer = await createUser("reviewer");
  const fresh = itestTerm();
  const existing = itestTerm();
  const id = await insertTerm(existing, "Old", org, { aliases: "기존표기" });
  const { status, body } = await upload("apply", reviewer.id, await xlsx([[fresh, "New", "기구"], [existing, "Changed", "기구"]]), {
    organizationId: org,
    decisions: { [`${id}:${existing}`]: "replace" },
  });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.counts, { added: 1, replaced: 1, kept: 0, excluded: 0 });
  const f = await glossaryRow(fresh);
  assert.deepEqual([f.status, f.essential, f.type, f.organizationId], ["approved", false, "Organization", org]);
  const r = await glossaryRow(existing);
  assert.deepEqual([r.english, r.aliases, r.status, r.approvedSnapshot], ["Changed", "기존표기", "approved", null]);
});

test("upload (reviewer): overlaps are kept by default; a term added after preview is not overwritten", async () => {
  const org = await orgId("org01");
  const reviewer = await createUser("reviewer");
  const korean = itestTerm();
  const file = await xlsx([[korean, "From file", "일반"]]);
  const preview = await upload("preview", reviewer.id, file, { organizationId: org });
  assert.equal(preview.body.preview.newRows.length, 1);
  await insertTerm(korean, "Approved meanwhile", org);
  const { body } = await upload("apply", reviewer.id, file, { organizationId: org });
  assert.deepEqual(body.counts, { added: 0, replaced: 0, kept: 1, excluded: 0 });
  assert.equal((await glossaryRow(korean)).english, "Approved meanwhile");
});

test("upload (reviewer): 필수 = O into an org book creates an essential term; blank creates non-essential", async () => {
  const org = await orgId("org01");
  const reviewer = await createUser("reviewer");
  const yes = itestTerm();
  const no = itestTerm();
  const file = await xlsx([[yes, "Yes", "일반", "", "", "", "O"], [no, "No", "일반", "", "", "", ""]]);
  const preview = await upload("preview", reviewer.id, file, { organizationId: org });
  assert.deepEqual(preview.body.preview.newRows.map((r: { essential: boolean }) => r.essential), [true, false]);
  assert.equal(preview.body.ignoredEssential, 0);
  const { status, body } = await upload("apply", reviewer.id, file, { organizationId: org });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal((await glossaryRow(yes)).essential, true);
  assert.equal((await glossaryRow(no)).essential, false);
});

test("upload (reviewer): replacing an essential term with a blank 필수 makes it non-essential", async () => {
  const org = await orgId("org01");
  const reviewer = await createUser("reviewer");
  const korean = itestTerm();
  const id = await insertTerm(korean, "Old", org, { essential: true });
  const { status, body } = await upload("apply", reviewer.id, await xlsx([[korean, "Changed", "일반"]]), {
    organizationId: org,
    decisions: { [`${id}:${korean}`]: "replace" },
  });
  assert.equal(status, 200, JSON.stringify(body));
  const r = await glossaryRow(korean);
  assert.deepEqual([r.english, r.essential], ["Changed", false]);
});

test("upload (reviewer): into common, X still creates an essential term", async () => {
  const reviewer = await createUser("reviewer");
  const fresh = itestTerm();
  const res = await upload("apply", reviewer.id, await xlsx([[fresh, "New", "일반", "", "", "", "X"]]), { organizationId: await orgId("common") });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal((await glossaryRow(fresh)).essential, true);
});

test("upload (org_reviewer): 필수 = O is ignored (non-essential) and preview reports ignoredEssential = 1", async () => {
  const org = await orgId("org01");
  const u = await createUser("org_reviewer", org);
  const fresh = itestTerm();
  const file = await xlsx([[fresh, "New", "일반", "", "", "", "O"]]);
  const preview = await upload("preview", u.id, file);
  assert.equal(preview.body.ignoredEssential, 1);
  assert.equal(preview.body.preview.newRows[0].essential, false);
  const res = await upload("apply", u.id, file);
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal((await glossaryRow(fresh)).essential, false);
});

test("upload (org_reviewer): rows land pending in own org; replacing an approved term snapshots it", async () => {
  const org = await orgId("org01");
  const u = await createUser("org_reviewer", org);
  const fresh = itestTerm();
  const existing = itestTerm();
  const id = await insertTerm(existing, "Old", org);
  const { status, body } = await upload("apply", u.id, await xlsx([[fresh, "New", "일반"], [existing, "Changed", "일반"]]), {
    decisions: { [`${id}:${existing}`]: "replace" },
  });
  assert.equal(status, 200, JSON.stringify(body));
  assert.deepEqual(body.counts, { added: 1, replaced: 1, kept: 0, excluded: 0 });
  const f = await glossaryRow(fresh);
  assert.deepEqual([f.status, f.essential, f.organizationId], ["pending", false, org]);
  const r = await glossaryRow(existing);
  assert.equal(r.english, "Changed");
  assert.equal(r.status, "pending");
  assert.equal(r.approvedSnapshot.english, "Old");
});

test("upload (org_reviewer): form organizationId pointing at another org is ignored", async () => {
  const org = await orgId("org01");
  const u = await createUser("org_reviewer", org);
  const fresh = itestTerm();
  const res = await upload("apply", u.id, await xlsx([[fresh, "New", "일반"]]), { organizationId: await orgId("common") });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const rows = await glossaryRows(fresh);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].organizationId, org);
  assert.equal(rows[0].essential, false);
});

test("upload (org_reviewer): cannot replace an essential term (kept instead)", async () => {
  const org = await orgId("org01");
  const u = await createUser("org_reviewer", org);
  const korean = itestTerm();
  const id = await insertTerm(korean, "Essential", org, { essential: true });
  const { body } = await upload("apply", u.id, await xlsx([[korean, "Changed", "일반"]]), {
    decisions: { [`${id}:${korean}`]: "replace" },
  });
  assert.deepEqual(body.counts, { added: 0, replaced: 0, kept: 1, excluded: 0 });
  assert.equal((await glossaryRow(korean)).english, "Essential");
});

test("upload: Internal row without description is 400 missing_description and writes nothing", async () => {
  const org = await orgId("org01");
  const u = await createUser("org_reviewer", org);
  const withDesc = itestTerm();
  const without = itestTerm();
  const file = await xlsx([[withDesc, "A", "일반"], [without, "B", "학술행사"]]);
  const res = await upload("apply", u.id, file);
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "missing_description");
  assert.deepEqual(res.body.korean, [without]);
  assert.equal(await glossaryRow(withDesc), undefined);
  assert.equal(await glossaryRow(without), undefined);

  // Supplying the description makes it go through as Internal.
  const ok = await upload("apply", u.id, file, { descriptions: { [without]: "뜻풀이" } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  const row = await glossaryRow(without);
  assert.deepEqual([row.type, row.description], ["Internal", "뜻풀이"]);
});

test("upload: a blank 분류 is excluded as a problem", async () => {
  const u = await createUser("org_reviewer", await orgId("org01"));
  const korean = itestTerm();
  const { body } = await upload("preview", u.id, await xlsx([[korean, "X", ""]]));
  assert.deepEqual(body.preview.problems.map((p: { reasons: string[] }) => p.reasons), [["missing_type"]]);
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

test("upload (org_reviewer): taking over an approved term's alias makes it pending with a snapshot; reject restores", async () => {
  const org = await orgId("org01");
  const u = await createUser("org_reviewer", org);
  const reviewer = await createUser("reviewer");
  const holder = itestTerm();
  const alias = itestTerm();
  const holderId = await insertTerm(holder, "Holder", org, { aliases: `${alias}, keep` });
  const file = await xlsx([[alias, "Takes alias", "일반"]]);

  const preview = await upload("preview", u.id, file);
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.ok(preview.body.preview.overlaps[0].existing.every((t: object) => !("status" in t)));

  const res = await upload("apply", u.id, file, { decisions: { [`${holderId}:${alias}`]: "replace" } });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const after = await glossaryRow(holder);
  assert.equal(after.aliases, "keep");
  assert.equal(after.status, "pending");
  assert.equal(after.approvedSnapshot.aliases, `${alias}, keep`);

  const rev = await api(reviewer.id, "POST", `/api/glossary/${holderId}/review`, { action: "reject" });
  assert.equal(rev.status, 200, JSON.stringify(rev.body));
  const restored = await glossaryRow(holder);
  assert.deepEqual([restored.aliases, restored.status], [`${alias}, keep`, "approved"]);
});

// ---- translation-flow suggest ----

const suggest = (userId: number, body: Record<string, unknown>) => api(userId, "POST", "/api/glossary/suggest", body);

async function ownRow(korean: string, organizationId: number) {
  const { rows } = await db.query(
    `SELECT english, status, essential, source, "organizationId" FROM "Glossary" WHERE korean = $1 AND "organizationId" = $2`,
    [korean, organizationId]
  );
  return rows[0];
}

test("suggest: org_user adds pending term to own org book", async () => {
  const org = await orgId("org01");
  const user = await createUser("org_user", org);
  const korean = itestTerm();
  const res = await suggest(user.id, { korean, english: "Alpha", type: "General", lastContext: "ctx" });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const row = await ownRow(korean, org);
  assert.equal(row.status, "pending");
  assert.equal(row.essential, false);
  assert.equal(row.source, "translation_flow");
});

test("suggest: unauthenticated is 401; account without organization is 400 no_organization", async () => {
  const res = await fetch(`${BASE_URL}/api/glossary/suggest`, { method: "POST", body: "{}" });
  assert.equal(res.status, 401);
  const reviewer = await createUser("reviewer");
  const r = await suggest(reviewer.id, { korean: itestTerm(), english: "X", type: "General" });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, "no_organization");
});

test("suggest: existing approved term in own book is left unchanged", async () => {
  const org = await orgId("org01");
  const user = await createUser("org_user", org);
  const korean = itestTerm();
  await insertTerm(korean, "Original", org, { status: "approved" });
  const res = await suggest(user.id, { korean, english: "Changed", type: "General" });
  assert.equal(res.status, 200);
  assert.equal(res.body.unchanged, true);
  const row = await ownRow(korean, org);
  assert.equal(row.english, "Original");
  assert.equal(row.status, "approved");
});

test("POST /api/glossary revives a hidden rejected term as pending with the new english", async () => {
  const org = await orgId("org01");
  const reviewer = await createUser("reviewer");
  const orgRev = await createUser("org_reviewer", org);
  const korean = itestTerm();
  const created = await api(orgRev.id, "POST", "/api/glossary", newBody(org, korean, { english: "Old" }));
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const rej = await api(reviewer.id, "POST", `/api/glossary/${created.body.term.id}/review`, { action: "reject" });
  assert.equal(rej.status, 200, JSON.stringify(rej.body));
  assert.equal((await termRow(korean)).status, "rejected");
  const again = await api(orgRev.id, "POST", "/api/glossary", newBody(org, korean, { english: "New" }));
  assert.equal(again.status, 201, JSON.stringify(again.body));
  const row = await termRow(korean);
  assert.equal(row.status, "pending");
  assert.equal(row.english, "New");
  assert.equal((await api(orgRev.id, "POST", "/api/glossary", newBody(org, korean, { english: "Dup" }))).status, 409);
});

test("suggest: rejected term comes back as pending with the new english", async () => {
  const org = await orgId("org01");
  const user = await createUser("org_user", org);
  const korean = itestTerm();
  await insertTerm(korean, "Old", org, { status: "rejected" });
  const res = await suggest(user.id, { korean, english: "New", type: "General" });
  assert.equal(res.status, 200);
  const row = await ownRow(korean, org);
  assert.equal(row.english, "New");
  assert.equal(row.status, "pending");
});

test("suggest: Internal without description is 400; missing english is 400 missing_fields", async () => {
  const org = await orgId("org01");
  const user = await createUser("org_user", org);
  const korean = itestTerm();
  const res = await suggest(user.id, { korean, english: "Z", type: "Internal" });
  assert.equal(res.status, 400);
  assert.equal(res.body.error, "missing_description");
  assert.equal((await suggest(user.id, { korean, english: "", type: "General" })).body.error, "missing_fields");
  assert.equal(await ownRow(korean, org), undefined);
});

test("rejected terms: org_user does not see them in list or export; reviewer does", async () => {
  const org1 = await orgId("org01");
  const reviewer = await createUser("reviewer");
  const u = await createUser("org_user", org1);
  const korean = itestTerm();
  await insertTerm(korean, "Rejected", org1, { status: "rejected" });

  const own = await api(u.id, "GET", `/api/glossary?organizationId=${org1}&q=${encodeURIComponent(korean)}`);
  assert.equal(own.body.terms.length, 0);
  const rev = await api(reviewer.id, "GET", `/api/glossary?organizationId=${org1}&q=${encodeURIComponent(korean)}`);
  assert.equal(rev.body.terms.length, 1);

  const csv = async (id: number) =>
    (await fetch(`${BASE_URL}/api/glossary/export`, { method: "POST", headers: { Cookie: sessionCookie(id) } })).text();
  assert.ok(!(await csv(u.id)).includes(korean));
  assert.ok((await csv(reviewer.id)).includes(korean));
});

// ---- admin users ----

async function adminCall(method: string, path: string, body?: unknown) {
  const admin = await createUser("admin");
  const res = await fetch(`${BASE_URL}/api/admin/users${path}`, {
    method,
    headers: { Cookie: sessionCookie(admin.id), "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: res.status, json: await res.json() };
}

async function adminCreate(body: Record<string, unknown>) {
  const r = await adminCall("POST", "", { username: `__itest_au_${randomUUID()}`, ...body });
  if (r.json.user) testUserIds.push(r.json.user.id);
  return r;
}

test("admin users: org_user without organization is 400 organization_required", async () => {
  const r = await adminCreate({ role: "org_user" });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, "organization_required");
  const common = await db.query(`SELECT id FROM "Organization" WHERE kind <> 'org' LIMIT 1`);
  const r2 = await adminCreate({ role: "org_user", organizationId: common.rows[0].id });
  assert.equal(r2.json.error, "organization_required");
});

test("admin users: reviewer is stored with organizationId null even if one is sent", async () => {
  const r = await adminCreate({ role: "reviewer", organizationId: await orgId("org01") });
  assert.equal(r.status, 200);
  const { rows } = await db.query(`SELECT "organizationId" FROM "User" WHERE id = $1`, [r.json.user.id]);
  assert.equal(rows[0].organizationId, null);
});

test("admin users: PATCH moves a user to another org; role change to reviewer clears it", async () => {
  const org1 = await orgId("org01");
  const org2 = await orgId("org02");
  const r = await adminCreate({ role: "org_user", organizationId: org1 });
  assert.equal(r.status, 200);
  const m = await adminCall("PATCH", `/${r.json.user.id}`, { organizationId: org2 });
  assert.equal(m.status, 200);
  const q = () => db.query(`SELECT role, "organizationId" FROM "User" WHERE id = $1`, [r.json.user.id]);
  assert.equal((await q()).rows[0].organizationId, org2);
  const bad = await adminCall("PATCH", `/${r.json.user.id}`, { role: "bogus" });
  assert.equal(bad.json.error, "invalid_role");
  const c = await adminCall("PATCH", `/${r.json.user.id}`, { role: "reviewer" });
  assert.equal(c.status, 200);
  assert.deepEqual((await q()).rows[0], { role: "reviewer", organizationId: null });
  const back = await adminCall("PATCH", `/${r.json.user.id}`, { role: "org_user" });
  assert.equal(back.json.error, "organization_required");
});

test("admin users: legacy role 'editor' is rejected", async () => {
  const r = await adminCreate({ role: "editor" });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, "invalid_role");
});

test("admin users: GET includes organization name", async () => {
  const org = await orgId("org01");
  const r = await adminCreate({ role: "org_user", organizationId: org });
  const list = await adminCall("GET", "");
  const u = list.json.users.find((x: { id: number }) => x.id === r.json.user.id);
  assert.equal(u.organizationId, org);
  assert.ok(u.organization.name);
});

test("admin users: reviewer -> org_user with organizationId in one PATCH", async () => {
  const org = await orgId("org01");
  const r = await adminCreate({ role: "reviewer" });
  const p = await adminCall("PATCH", `/${r.json.user.id}`, { role: "org_user", organizationId: org });
  assert.equal(p.status, 200);
  const { rows } = await db.query(`SELECT role, "organizationId" FROM "User" WHERE id = $1`, [r.json.user.id]);
  assert.deepEqual(rows[0], { role: "org_user", organizationId: org });
});

test("admin users: PATCH role-only to org role succeeds when existing org is kind=org", async () => {
  const org = await orgId("org01");
  const r = await adminCreate({ role: "org_user", organizationId: org });
  assert.equal((await adminCall("PATCH", `/${r.json.user.id}`, { role: "org_reviewer" })).status, 200);
  const { rows } = await db.query(`SELECT role, "organizationId" FROM "User" WHERE id = $1`, [r.json.user.id]);
  assert.deepEqual(rows[0], { role: "org_reviewer", organizationId: org });
});

test("admin users: PATCH role + common/reference book as organization is 400 organization_required", async () => {
  const r = await adminCreate({ role: "reviewer" });
  const { rows } = await db.query(`SELECT id FROM "Organization" WHERE kind IN ('common','reference')`);
  assert.ok(rows.length > 0);
  for (const b of rows) {
    const p = await adminCall("PATCH", `/${r.json.user.id}`, { role: "org_user", organizationId: b.id });
    assert.equal(p.status, 400);
    assert.equal(p.json.error, "organization_required");
  }
});

function feedbackCall(method: string, userId: number | null, body?: unknown) {
  return fetch(`${BASE_URL}/api/feedback`, {
    method,
    headers: { "Content-Type": "application/json", ...(userId ? { cookie: sessionCookie(userId) } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("feedback: any user can post; blank or >2000 chars is 400", async () => {
  const u = await createUser("org_user", await orgId("org01"));
  assert.equal((await feedbackCall("POST", null, { message: "x" })).status, 401);
  for (const message of ["", "   ", "a".repeat(2001), "  " + "a".repeat(2001) + "  ", 5]) {
    const res = await feedbackCall("POST", u.id, { message });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, "invalid_message");
  }
  assert.equal((await feedbackCall("POST", u.id, { message: "  hello  " })).status, 201);
  assert.equal((await feedbackCall("POST", u.id, { message: "a".repeat(2000) })).status, 201);
  const { rows } = await db.query(`SELECT message FROM "Feedback" WHERE "userId" = $1 ORDER BY id`, [u.id]);
  assert.equal(rows[0].message, "hello");
});

test("feedback: org_user cannot list; reviewer sees username and message", async () => {
  const u = await createUser("org_user", await orgId("org01"));
  const r = await createUser("reviewer");
  await feedbackCall("POST", u.id, { message: "please fix" });
  assert.equal((await feedbackCall("GET", null)).status, 401);
  assert.equal((await feedbackCall("GET", u.id)).status, 403);
  const res = await feedbackCall("GET", r.id);
  assert.equal(res.status, 200);
  const { feedback } = await res.json();
  const mine = feedback.find((f: { message: string }) => f.message === "please fix");
  assert.ok(mine && mine.username.startsWith("__itest_org_user_") && mine.createdAt && mine.id);
});
