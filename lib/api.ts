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

export function analyze(text: string) {
  return request<AnalyzeResult>("/api/analyze", {
    method: "POST",
    body: JSON.stringify({ text }),
  });
}

export function translate(text: string) {
  return request<TranslateResult>("/api/translate", {
    method: "POST",
    body: JSON.stringify({ text }),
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

function uploadForm(file: File, decisions?: Record<string, Decision>) {
  const form = new FormData();
  form.set("file", file);
  if (decisions) form.set("decisions", JSON.stringify(decisions));
  return form;
}

export function previewGlossaryUpload(file: File) {
  return request<UploadPreviewResponse>("/api/glossary/import/preview", { method: "POST", body: uploadForm(file) });
}

export function applyGlossaryUpload(file: File, decisions: Record<string, Decision>) {
  return request<
    | { ok: true; mode: "applied"; counts: { added: number; replaced: number; kept: number; excluded: number } }
    | { ok: true; mode: "suggested"; counts: { suggested: number; excluded: number } }
  >("/api/glossary/import/apply", { method: "POST", body: uploadForm(file, decisions) });
}
