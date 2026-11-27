import { NextRequest, NextResponse } from "next/server";
import { getSessionUserFromRequest } from "@/lib/auth";
import { isReviewer } from "@/lib/permissions";
import { classifyUpload, effectiveEssential, restrictEssential, type NormalizedRow } from "@/lib/glossary-import";
import { loadExistingTerms, readUploadFromForm, resolveUploadBook, uploadErrorResponse } from "@/lib/glossary-import-server";
import { loadTypes, toClientTerm } from "@/lib/glossary-server";

export const runtime = "nodejs"; // exceljs + Prisma need Node, not edge
export const dynamic = "force-dynamic"; // session-cookie-dependent response -- never let Vercel/Next cache this across users

// Reviewers and org_reviewers may preview; nothing is written.
export async function POST(request: NextRequest) {
  const user = await getSessionUserFromRequest(request);
  if (!user) {
    return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  }
  try {
    const form = await request.formData();
    const book = await resolveUploadBook(user, form);
    if ("status" in book) return NextResponse.json(book.body, { status: book.status });
    const rows = await readUploadFromForm(form);
    const existing = await loadExistingTerms(book.organizationId);
    const preview = classifyUpload(rows, existing, await loadTypes());
    const reviewer = isReviewer(user);
    // Show what will be stored, and count 필수 marks that won't be.
    let ignoredEssential = 0;
    const effective = (r: NormalizedRow): NormalizedRow => {
      const essential = effectiveEssential(r.essential, book.kind, reviewer);
      if (r.essential && !essential) ignoredEssential++;
      return { ...r, essential };
    };
    const newRows = preview.newRows.map(effective);
    const overlaps = preview.overlaps.map((o) => {
      const collisions = restrictEssential(o.collisions, existing, reviewer);
      const ids = new Set(collisions.map((c) => c.termId));
      return { ...o, row: effective(o.row), collisions, existing: existing.filter((t) => ids.has(t.id)).map((t) => toClientTerm(t, user)) };
    });
    return NextResponse.json({ ok: true, preview: { ...preview, newRows, overlaps }, canApply: true, ignoredEssential });
  } catch (err) {
    const mapped = uploadErrorResponse(err);
    if (mapped) return NextResponse.json(mapped.body, { status: mapped.status });
    throw err;
  }
}
