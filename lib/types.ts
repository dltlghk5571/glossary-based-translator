import type { ExistingTerm, UploadPreview } from "./glossary-import";

export type CandidateTerm = {
  ko_term: string;
  type?: string;
  reason?: string;
  context_sentence?: string;
  suggested_translation?: string;
  priority?: "high" | "medium" | "low";
};

export type MatchedTerm = {
  ko_term: string;
  en_term: string;
  matched_text: string;
  start: number;
  end: number;
  matched_via: "ko_term" | "alias";
};

export type AnalyzeResult = {
  candidate_terms: CandidateTerm[];
  matched_terms: MatchedTerm[];
  missing_terms: CandidateTerm[];
  warnings: string[];
};

export type AuditViolation = {
  ko_term: string;
  required_en_term: string;
  found: string;
  issue: string;
};

export type AuditReport = {
  has_violation: boolean;
  violations: AuditViolation[];
  format_warnings: string[];
};

// A same-tier glossary conflict in a translation; options[0] is the default (= current).
export type TermChoice = {
  ko_term: string;
  current: string;
  options: { en_term: string; org_name: string }[];
};

export type TranslateResult = {
  translation: string;
  audit_report: AuditReport;
  warnings: string[];
  term_choices: TermChoice[];
  applied_terms: string[];
};

export type GlossaryTerm = {
  id: number;
  korean: string;
  english: string;
  description: string | null;
  category: string | null;
  type: string;
  aliases: string;
  usageNote: string;
  status?: string; // omitted for non-reviewers
  approvedSnapshot?: unknown;
  essential: boolean;
  organizationId: number;
  organization?: { id: number; name: string; kind: string };
  source: string;
  lastContext: string;
};

export type GlossaryTypeOption = { value: string; label: string };
export type OrganizationInfo = { id: number; code: string; name: string; kind: "common" | "reference" | "org" };

export type GlossaryStatus = "approved" | "pending" | "rejected";

export type QuotaInfo = {
  limit: number;
  used: number;
  bonus: number;
  remaining: number;
  pendingRequest: boolean;
};

export type OrgQuota = {
  id: number;
  username: string;
  monthlyTokenLimit: number;
  tokensUsedThisPeriod: number;
  bonusTokens: number;
};

export type TranslationHistoryEntry = {
  id: number;
  sourceText: string;
  translatedText: string;
  createdAt: string;
};

export type TopUpRequest = {
  id: number;
  userId: number;
  status: string;
  grantedTokens: number | null;
  note: string;
  createdAt: string;
  user: { username: string };
};

// Preview overlaps carry the existing terms they collide with, so the UI can
// show existing vs uploaded values side by side.
export type UploadPreviewResponse = {
  ok: true;
  preview: Omit<UploadPreview, "overlaps"> & { overlaps: (UploadPreview["overlaps"][number] & { existing: ExistingTerm[] })[] };
  canApply: boolean;
  ignoredEssential: number; // 필수 marks the uploader may not set (org_reviewer)
};
