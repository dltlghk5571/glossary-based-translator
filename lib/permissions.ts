// Pure permission rules (no imports: loaded directly by node --test).
export const ROLES = ["admin", "reviewer", "org_reviewer", "org_user"] as const;
export type Role = (typeof ROLES)[number];
export type Actor = { role: string; organizationId: number | null };
export type BookKind = "common" | "reference" | "org";
export type TermScope = { organizationId: number; bookKind: BookKind; essential: boolean };

export function isReviewer(a: Actor | null): boolean {
  return !!a && (a.role === "admin" || a.role === "reviewer");
}

export function canCreateIn(a: Actor | null, book: { id: number; kind: BookKind }): boolean {
  if (!a || book.kind === "reference") return false;
  if (isReviewer(a)) return true;
  return a.role === "org_reviewer" && book.kind === "org" && a.organizationId === book.id;
}

// Edit and delete share this rule.
export function canWriteTerm(a: Actor | null, t: TermScope): boolean {
  if (!a || t.bookKind === "reference") return false;
  if (isReviewer(a)) return true;
  return a.role === "org_reviewer" && t.bookKind === "org" && !t.essential && a.organizationId === t.organizationId;
}

// Shared by admin user POST/PATCH. `org` is the referenced Organization row (or null).
export function validateMembership(role: string, org: { kind: string } | null): "invalid_role" | "organization_required" | null {
  if (!(ROLES as readonly string[]).includes(role)) return "invalid_role";
  if ((role === "org_reviewer" || role === "org_user") && org?.kind !== "org") return "organization_required";
  return null;
}

// otherActiveAdminCount: non-suspended admins other than the target.
export function wouldRemoveLastAdmin(targetRole: string, newRole: string, otherActiveAdminCount: number): boolean {
  return targetRole === "admin" && newRole !== "admin" && otherActiveAdminCount === 0;
}

export const canSetEssential = isReviewer;

export function canUpload(a: Actor | null): boolean {
  return isReviewer(a) || a?.role === "org_reviewer";
}

export function canAddFromTranslation(a: Actor | null): boolean {
  return !!a && a.organizationId !== null && (a.role === "org_user" || a.role === "org_reviewer");
}

export function visibleBookFilter(a: Actor): { all: true } | { organizationIds: "own"; kinds: BookKind[] } {
  return isReviewer(a) ? { all: true } : { organizationIds: "own", kinds: ["common", "reference", "org"] };
}
