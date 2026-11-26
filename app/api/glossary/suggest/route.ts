import { NextRequest, NextResponse } from "next/server";
import { getSessionUserFromRequest } from "@/lib/auth";
import { canAddFromTranslation } from "@/lib/permissions";
import { validateTermInput } from "@/lib/glossary-rules";
import { isUniqueViolation, loadTypeValues } from "@/lib/glossary-server";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs"; // Prisma's pg driver adapter needs Node, not edge
export const dynamic = "force-dynamic"; // session-cookie-dependent response -- never let Vercel/Next cache this across users

// Translate flow: a term the analyzer found missing goes into the caller's OWN
// organization book as pending. Existing approved/pending rows are never
// touched; a rejected one is overwritten and revived as pending.
export async function POST(request: NextRequest) {
  const user = await getSessionUserFromRequest(request);
  if (!user) return NextResponse.json({ ok: false, error: "unauthorized" }, { status: 401 });
  if (!canAddFromTranslation(user) || user.organizationId === null) {
    return NextResponse.json({ ok: false, error: "no_organization" }, { status: 400 });
  }
  const organizationId = user.organizationId;

  const body = (await request.json().catch(() => ({}))) ?? {};
  const korean = String(body.korean ?? "").trim();
  const english = String(body.english ?? "").trim();
  if (!korean || !english) return NextResponse.json({ ok: false, error: "missing_fields" }, { status: 400 });

  const type = String(body.type ?? "General").trim() || "General";
  const description = body.description == null ? null : String(body.description).trim() || null;
  const invalid = validateTermInput({ type, description }, await loadTypeValues());
  if (invalid) return NextResponse.json({ ok: false, error: invalid }, { status: 400 });

  const data = {
    english,
    type,
    description,
    aliases: String(body.aliases ?? "").trim(),
    lastContext: String(body.lastContext ?? ""),
    status: "pending",
    essential: false,
    approvedSnapshot: undefined,
    source: "translation_flow",
  };
  const where = { organizationId_korean: { organizationId, korean } };

  // At most two passes: a P2002 on create means someone else just created it,
  // so re-read and apply the exists-branch.
  for (let attempt = 0; attempt < 2; attempt++) {
    const existing = await prisma.glossary.findUnique({ where });
    if (!existing) {
      try {
        await prisma.glossary.create({ data: { ...data, korean, organizationId } });
        return NextResponse.json({ ok: true });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        continue;
      }
    }
    if (existing.status !== "rejected") return NextResponse.json({ ok: true, unchanged: true });
    await prisma.glossary.update({ where: { id: existing.id }, data });
    return NextResponse.json({ ok: true });
  }
  return NextResponse.json({ ok: true, unchanged: true });
}
