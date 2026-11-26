import { NextRequest, NextResponse } from "next/server";
import { getSessionUserFromRequest } from "@/lib/auth";
import { isReviewer } from "@/lib/permissions";
import { newTermStatus } from "@/lib/glossary-rules";
import { applyDescriptions, classifyUpload, planApply, restrictEssential } from "@/lib/glossary-import";
import {
  APPLY_TX_OPTIONS,
  MissingDescriptionError,
  executePlans,
  loadExistingTerms,
  parseDecisions,
  parseDescriptions,
  readUploadFromForm,
  resolveUploadBook,
  uploadErrorResponse,
} from "@/lib/glossary-import-server";
import { loadTypes } from "@/lib/glossary-server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs"; // exceljs + Prisma need Node, not edge
export const dynamic = "force-dynamic"; // session-cookie-dependent response -- never let Vercel/Next cache this across users

// The file is re-read and everything recomputed here -- the client's preview,
// organizationId (for org_reviewers), status and essential are never trusted.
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
    const decisions = parseDecisions(form.get("decisions"));
    const descriptions = parseDescriptions(form.get("descriptions"));
    const reviewer = isReviewer(user);
    const status = newTermStatus(user.role);

    const counts = await prisma.$transaction(async (tx) => {
      const existing = await loadExistingTerms(book.organizationId, tx);
      const preview = classifyUpload(rows, existing, await loadTypes(tx));
      const filledNew = applyDescriptions(preview.newRows, descriptions);
      const filledOver = applyDescriptions(preview.overlaps.map((o) => o.row), descriptions);
      const missing = [...filledNew.missing, ...filledOver.missing];
      if (missing.length) throw new MissingDescriptionError(missing);
      const plans = [
        ...filledNew.rows.map((row) => planApply(row, [], decisions, "excel", status)),
        ...preview.overlaps.map((o, i) =>
          planApply(filledOver.rows[i], restrictEssential(o.collisions, existing, reviewer), decisions, "excel", status)
        ),
      ];
      await executePlans(tx, plans, book.organizationId, user.role);
      return {
        added: plans.filter((p) => p.kind === "create").length,
        replaced: plans.filter((p) => p.kind === "update").length,
        kept: plans.filter((p) => p.kind === "skip").length,
        excluded: preview.problems.length,
      };
    }, APPLY_TX_OPTIONS);
    return NextResponse.json({ ok: true, mode: "applied", counts });
  } catch (err) {
    const mapped = uploadErrorResponse(err);
    if (mapped) return NextResponse.json(mapped.body, { status: mapped.status });
    throw err;
  }
}
