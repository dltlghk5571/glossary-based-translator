import type { AnalyzeResult, GlossaryTerm, GlossaryTypeOption, OrganizationInfo, OrgQuota, QuotaInfo, TopUpRequest, TranslateResult, TranslationHistoryEntry, UploadPreviewResponse } from "./types";
import type { Decision } from "./glossary-import";

export class QuotaExceededClientError extends Error {
  quota: { limit: number; used: number; bonus: number; remaining: number };
  constructor(quota: { limit: number; used: number; bonus: number; remaining: number }) {
    super("한도를 초과했습니다.");
    this.quota = quota;
  }
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...init,
      // FormData bodies need the browser's own multipart Content-Type (with boundary).
      headers: init?.body instanceof FormData ? init.headers : { "Content-Type": "application/json", ...(init?.headers || {}) },
    });
  } catch {
    throw new Error("서버에 연결할 수 없습니다. 네트워크 상태를 확인하고 다시 시도해주세요.");
  }

  // A failed serverless function (timeout, crash, platform-level 502/504) can
  // return an HTML error page instead of JSON -- don't let that surface as a
  // raw "Unexpected token <" parse error.
  let data: unknown = null;
  try {
    data = await res.json();
  } catch {
    // not JSON -- fall through, handled below
  }

  if (!res.ok) {
    const errorBody = data as { error?: string; quota?: { limit: number; used: number; bonus: number; remaining: number } } | null;
    if (res.status === 403 && errorBody?.error === "quota_exceeded" && errorBody.quota) {
      throw new QuotaExceededClientError(errorBody.quota);
    }
    throw new Error(errorBody?.error || `요청이 실패했습니다 (HTTP ${res.status}). 잠시 후 다시 시도해주세요.`);
  }
  if (data === null) {
    throw new Error("서버 응답을 처리할 수 없습니다. 잠시 후 다시 시도해주세요.");
  }
  return data as T;
}

export function analyze(text: string, partnerOrgIds: number[] = []) {
  return request<AnalyzeResult>("/api/analyze", {
    method: "POST",
    body: JSON.stringify({ text, partner_org_ids: partnerOrgIds }),
  });
}

export function translate(text: string, partnerOrgIds: number[] = []) {
  return request<TranslateResult>("/api/translate", {
    method: "POST",
    body: JSON.stringify({ text, partner_org_ids: partnerOrgIds }),
  });
}

// Translate flow: adds a missing term to the caller's own org book as pending.
export function addTermFromTranslation(body: {
  korean: string;
  english: string;
  type: string;
  description?: string;
  aliases?: string;
  lastContext?: string;
}) {
  return request<{ ok: true; unchanged?: true }>("/api/glossary/suggest", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

export function listGlossary(params: { organizationId?: number; status?: string; q?: string }) {
  const query = new URLSearchParams();
  if (params.organizationId !== undefined) query.set("organizationId", String(params.organizationId));
  if (params.status) query.set("status", params.status);
  if (params.q) query.set("q", params.q);
  return request<{ ok: true; terms: GlossaryTerm[] }>(`/api/glossary?${query.toString()}`);
}

export function createGlossaryTerm(body: {
  organizationId: number;
  korean: string;
  english: string;
  type: string;
  aliases?: string;
  usageNote?: string;
  description?: string | null;
  essential?: boolean;
}) {
  return request<{ ok: true; term: GlossaryTerm }>("/api/glossary", { method: "POST", body: JSON.stringify(body) });
}

export function updateGlossaryTerm(
  id: number,
  patch: Partial<Pick<GlossaryTerm, "english" | "type" | "aliases" | "usageNote" | "description" | "essential">>,
) {
  return request<{ ok: true; term: GlossaryTerm }>(`/api/glossary/${id}`, { method: "PATCH", body: JSON.stringify(patch) });
}

export function deleteGlossaryTerm(id: number) {
  return request<{ ok: true }>(`/api/glossary/${id}`, { method: "DELETE" });
}

export function reviewGlossaryTerm(id: number, action: "approve" | "reject") {
  return request<{ ok: true; term: GlossaryTerm }>(`/api/glossary/${id}/review`, { method: "POST", body: JSON.stringify({ action }) });
}

export function listGlossaryTypes() {
  return request<{ ok: true; types: GlossaryTypeOption[] }>("/api/glossary/types");
}

export function addGlossaryType(value: string, label: string) {
  return request<{ ok: true; type: GlossaryTypeOption }>("/api/glossary/types", { method: "POST", body: JSON.stringify({ value, label }) });
}

export function listOrganizations() {
  return request<{ ok: true; organizations: OrganizationInfo[] }>("/api/organizations");
}

export function getQuota() {
  return request<{ ok: true } & QuotaInfo>("/api/quota");
}

export function requestTopUp(note: string) {
  return request<{ ok: true; topUp: { id: number } }>("/api/quota/topup-request", {
    method: "POST",
    body: JSON.stringify({ note }),
  });
}

export function adminListQuotas() {
  return request<{ ok: true; orgs: OrgQuota[] }>("/api/admin/quota");
}

export function adminUpdateQuotaLimit(userId: number, monthlyTokenLimit: number) {
  return request<{ ok: true; org: OrgQuota }>("/api/admin/quota", {
    method: "PATCH",
    body: JSON.stringify({ userId, monthlyTokenLimit }),
  });
}

export function adminListTopUps() {
  return request<{ ok: true; requests: TopUpRequest[] }>("/api/admin/topups");
}

export function adminResolveTopUp(id: number, action: "approve" | "deny", grantedTokens?: number) {
  return request<{ ok: true }>("/api/admin/topups", {
    method: "POST",
    body: JSON.stringify({ id, action, grantedTokens }),
  });
}

export function listHistory() {
  return request<{ ok: true; translations: TranslationHistoryEntry[] }>("/api/history");
}

function uploadForm(file: File, opts: { organizationId?: number; decisions?: Record<string, Decision>; descriptions?: Record<string, string> } = {}) {
  const form = new FormData();
  form.set("file", file);
  if (opts.organizationId !== undefined) form.set("organizationId", String(opts.organizationId));
  if (opts.decisions) form.set("decisions", JSON.stringify(opts.decisions));
  if (opts.descriptions) form.set("descriptions", JSON.stringify(opts.descriptions));
  return form;
}

export function previewGlossaryUpload(file: File, organizationId?: number) {
  return request<UploadPreviewResponse>("/api/glossary/import/preview", { method: "POST", body: uploadForm(file, { organizationId }) });
}

export function applyGlossaryUpload(
  file: File,
  opts: { organizationId?: number; decisions: Record<string, Decision>; descriptions: Record<string, string> },
) {
  return request<{ ok: true; mode: "applied"; counts: { added: number; replaced: number; kept: number; excluded: number } }>("/api/glossary/import/apply", { method: "POST", body: uploadForm(file, opts) });
}

export type FeedbackEntry = { id: number; message: string; createdAt: string; username: string };

export function sendFeedback(message: string) {
  return request<{ ok: true }>("/api/feedback", { method: "POST", body: JSON.stringify({ message }) });
}

export function listFeedback() {
  return request<{ ok: true; feedback: FeedbackEntry[] }>("/api/feedback");
}

// API error codes -> Korean. Unknown messages (already Korean from request()) pass through.
const ERROR_TEXT: Record<string, string> = {
  unauthorized: "로그인이 필요합니다.",
  forbidden: "권한이 없습니다.",
  missing_fields: "한국어와 영어를 모두 입력하세요.",
  unknown_type: "알 수 없는 분류입니다.",
  missing_description: "Internal 분류는 설명이 필요합니다.",
  duplicate_korean: "이 단어장에 같은 한국어 용어가 이미 있습니다.",
  duplicate_type: "이미 있는 분류 값입니다.",
  empty_patch: "바뀐 내용이 없습니다.",
  not_pending: "이미 처리된 용어입니다.",
  no_organization: "소속 기구가 없는 계정입니다.",
  organization_required: "소속 기구(또는 올릴 단어장)를 먼저 선택하세요.",
  organization_not_found: "단어장을 찾을 수 없습니다.",
  unreadable: "엑셀 파일을 읽을 수 없습니다",
  no_sheet: "'용어집' 시트가 없습니다",
  missing_header: "필수 제목(한국어 용어, 영어 번역)이 없습니다",
  too_many_rows: "한 번에 2,000행까지 올릴 수 있습니다",
  too_large: "파일은 2MB까지 올릴 수 있습니다",
  invalid_message: "내용을 1자 이상 2,000자 이하로 입력하세요.",
  invalid_role: "알 수 없는 권한입니다.",
  last_admin: "마지막 관리자의 권한은 바꿀 수 없습니다.",
  surface_conflict: "다른 사람이 방금 용어집을 바꿨습니다. 다시 미리보기 해주세요",
};

export function errorText(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return ERROR_TEXT[msg] ?? (/^[a-z_]+$/.test(msg) ? "요청이 실패했습니다. 잠시 후 다시 시도해주세요." : msg);
}
