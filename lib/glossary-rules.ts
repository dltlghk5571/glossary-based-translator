// Pure glossary status rules (no runtime imports: loaded directly by node --test).
export type Status = "approved" | "pending" | "rejected";
export type Snapshot = { english: string; type: string; aliases: string; usageNote: string; description: string | null };
export type TermState = Snapshot & { status: Status; essential: boolean; approvedSnapshot: Snapshot | null };
export type EditPatch = Partial<Snapshot>;

const reviewer = (role: string) => role === "admin" || role === "reviewer";

export function newTermStatus(actorRole: string): Status {
  return reviewer(actorRole) ? "approved" : "pending";
}

export function applyEdit(current: TermState, patch: EditPatch, actorRole: string): Partial<TermState> {
  if (reviewer(actorRole)) return { ...patch };
  if (current.status !== "approved") return { ...patch, status: "pending" };
  const { english, type, aliases, usageNote, description } = current;
  return { ...patch, status: "pending", approvedSnapshot: { english, type, aliases, usageNote, description } };
}

export function applyReview(current: TermState, action: "approve" | "reject"): Partial<TermState> {
  if (action === "approve") return { status: "approved", approvedSnapshot: null };
  if (current.approvedSnapshot) return { ...current.approvedSnapshot, status: "approved", approvedSnapshot: null };
  return { status: "rejected" };
}

// "Internal" terms must explain themselves; other known types need nothing extra.
export function validateTermInput(
  input: { type: string; description?: string | null },
  typeValues: string[],
): "unknown_type" | "missing_description" | null {
  if (!typeValues.includes(input.type)) return "unknown_type";
  if (input.type === "Internal" && !input.description?.trim()) return "missing_description";
  return null;
}
