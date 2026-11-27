"use client";

import { useEffect, useState } from "react";
import { analyze, getQuota, QuotaExceededClientError, listGlossaryTypes, listOrganizations, requestTopUp, addTermFromTranslation, translate } from "@/lib/api";
import type { AnalyzeResult, CandidateTerm, GlossaryTypeOption, OrganizationInfo, QuotaInfo, TranslateResult } from "@/lib/types";
import TranslationPanel from "@/components/TranslationPanel";

type MissingEdit = { en_term: string; aliases: string; register: boolean; type: string; description: string };

const SAVE_ERRORS: Record<string, string> = {
  no_organization: "소속 기구가 없는 계정은 단어장에 등록할 수 없어요. 'AI 임의 번역'을 선택해 주세요.",
  missing_description: "영문 표기와 설명(내부·기타)을 채워 주세요.",
  missing_fields: "영문 표기와 설명(내부·기타)을 채워 주세요.",
  unknown_type: "알 수 없는 Type이에요. 목록에서 다시 선택해 주세요.",
};
type Phase = "idle" | "analyzing" | "reviewing" | "translating";

export default function TranslateClient({ canRegister, ownOrganizationId }: { canRegister: boolean; ownOrganizationId: number | null }) {
  const [text, setText] = useState("");
  const [phase, setPhase] = useState<Phase>("idle");
  const [analyzeResult, setAnalyzeResult] = useState<AnalyzeResult | null>(null);
  const [edits, setEdits] = useState<Record<string, MissingEdit>>({});
  const [translateResult, setTranslateResult] = useState<TranslateResult | null>(null);
  const [error, setError] = useState("");
  const [types, setTypes] = useState<GlossaryTypeOption[]>([]);
  const [quota, setQuota] = useState<QuotaInfo | null>(null);
  const [blockedQuota, setBlockedQuota] = useState<{ limit: number; used: number; bonus: number; remaining: number } | null>(null);
  const [topUpNote, setTopUpNote] = useState("");
  const [requestingTopUp, setRequestingTopUp] = useState(false);
  // Partner organizations for this visit only (pick order = array order); never stored.
  const [partnerOrgs, setPartnerOrgs] = useState<OrganizationInfo[]>([]);
  const [partners, setPartners] = useState<number[]>([]);
  const [resultKey, setResultKey] = useState(0);

  async function loadQuota() {
    try {
      const q = await getQuota();
      setQuota(q);
    } catch {
      // non-fatal -- balance display is a convenience, don't block the page on it
    }
  }

  useEffect(() => {
    loadQuota();
    listGlossaryTypes().then((r) => setTypes(r.types)).catch(() => {});
  }, []);

  useEffect(() => {
    listOrganizations()
      .then((r) => setPartnerOrgs(r.organizations.filter((o) => o.kind === "org" && o.id !== ownOrganizationId)))
      .catch(() => {}); // non-fatal: the picker just stays hidden
  }, [ownOrganizationId]);

  const busy = phase === "analyzing" || phase === "translating";

  async function runTranslate() {
    setPhase("translating");
    try {
      const result = await translate(text, partners);
      setTranslateResult(result);
      setResultKey((k) => k + 1);
      setPartners([]); // spec: each translation starts with no partner organizations
      setAnalyzeResult(null);
      setBlockedQuota(null);
      setPhase("idle");
      await loadQuota();
    } catch (err) {
      if (err instanceof QuotaExceededClientError) {
        setBlockedQuota(err.quota);
        await loadQuota();
      } else {
        setError(err instanceof Error ? err.message : "Translate failed");
      }
      setPhase("idle");
    }
  }

  async function handleTranslateClick() {
    if (!text.trim() || busy) return;
    setError("");
    setBlockedQuota(null);
    setTranslateResult(null);
    setPhase("analyzing");
    try {
      const result = await analyze(text, partners);
      if (result.missing_terms.length === 0) {
        await runTranslate();
        return;
      }
      setAnalyzeResult(result);
      const initial: Record<string, MissingEdit> = {};
      for (const t of result.missing_terms) {
        const known = types.some((o) => o.value === t.type);
        initial[t.ko_term] = {
          en_term: t.suggested_translation || "",
          aliases: "",
          register: canRegister,
          type: known ? (t.type as string) : "General",
          description: "",
        };
      }
      setEdits(initial);
      setPhase("reviewing");
    } catch (err) {
      if (err instanceof QuotaExceededClientError) {
        setBlockedQuota(err.quota);
        await loadQuota();
      } else {
        setError(err instanceof Error ? err.message : "Analyze failed");
      }
      setPhase("idle");
    }
  }

  function togglePartner(id: number) {
    setPartners((prev) => (prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id]));
  }

  function updateEdit(koTerm: string, field: keyof MissingEdit, value: string | boolean) {
    setEdits((prev) => ({ ...prev, [koTerm]: { ...prev[koTerm], [field]: value } }));
  }

  async function handleRequestTopUp() {
    setRequestingTopUp(true);
    try {
      await requestTopUp(topUpNote.trim());
      setTopUpNote("");
      await loadQuota();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setRequestingTopUp(false);
    }
  }

  const incomplete = Object.values(edits).some(
    (e) => e.register && (!e.en_term.trim() || (e.type === "Internal" && !e.description.trim()))
  );

  async function handleSaveAndTranslate() {
    if (!analyzeResult) return;
    setError("");
    try {
      for (const term of analyzeResult.missing_terms) {
        const edit = edits[term.ko_term];
        if (!edit || !edit.register) continue;
        await addTermFromTranslation({
          korean: term.ko_term,
          english: edit.en_term.trim(),
          type: edit.type,
          description: edit.type === "Internal" ? edit.description.trim() : undefined,
          aliases: edit.aliases.trim(),
          lastContext: term.context_sentence || "",
        });
      }
      await runTranslate();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      setError(SAVE_ERRORS[msg] ?? "저장하지 못했어요. 잠시 후 다시 시도해 주세요.");
      setPhase("reviewing");
    }
  }

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>Translate</h1>
          <p className="subtitle">한국어 원문을 붙여넣고 Translate를 누르세요.</p>
          {quota && (
            <p className="hint">
              이번 달 잔여 토큰: {quota.remaining.toLocaleString()} / {(quota.limit + quota.bonus).toLocaleString()}
            </p>
          )}
        </div>
      </div>

      <section className="card">
        {partnerOrgs.length > 0 && (
          <details style={{ marginBottom: 10 }}>
            <summary>
              협력기구 (선택)
              {partners.length > 0 && <span className="hint"> · {partners.map((id) => partnerOrgs.find((o) => o.id === id)?.name).join(", ")}</span>}
            </summary>
            <p className="hint">공동 사업 상대 기구의 단어장도 함께 적용해요. 겹치는 용어는 번역 결과에서 골라 바꿀 수 있어요.</p>
            <fieldset disabled={busy || phase === "reviewing"} style={{ border: 0, padding: 0, margin: 0, display: "flex", flexWrap: "wrap", gap: "4px 14px" }}>
              {partnerOrgs.map((o) => (
                <label key={o.id}>
                  <input type="checkbox" checked={partners.includes(o.id)} onChange={() => togglePartner(o.id)} /> {o.name}
                </label>
              ))}
            </fieldset>
          </details>
        )}
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="번역할 한국어 원문을 입력하세요"
          rows={10}
        />
        <div style={{ marginTop: 10 }}>
          <button className="btn btn-primary" onClick={handleTranslateClick} disabled={busy || phase === "reviewing" || !text.trim()}>
            {phase === "analyzing" ? "Checking glossary terms..." : phase === "translating" ? "Translating..." : "Translate"}
          </button>
        </div>
        {error && <p className="error-text">{error}</p>}
      </section>

      {phase === "reviewing" && analyzeResult && (
        <section className="card" style={{ marginTop: 16 }}>
          <h2 style={{ marginTop: 0, fontSize: 15 }}>Missing Glossary Terms ({analyzeResult.missing_terms.length})</h2>
          <p className="hint">번역 전에 아래 용어의 공식 영문 번역을 확인/입력하고 저장하면 이어서 번역이 진행됩니다.</p>
          {!canRegister && <p className="hint">소속 기구가 없는 계정이라 단어장에 등록할 수 없어요. 모든 용어는 AI가 번역합니다.</p>}
          {canRegister && <p className="hint">&lsquo;단어장에 등록&rsquo;한 용어는 우리 기구 단어장에 승인 대기로 저장되고 이번 번역에 바로 쓰입니다. &lsquo;AI 임의 번역&rsquo;은 저장하지 않습니다.</p>}
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Korean</th>
                  <th>Suggested</th>
                  <th>English (en_term)</th>
                  <th>Aliases</th>
                  <th>등록</th>
                  <th>Type</th>
                </tr>
              </thead>
              <tbody>
                {analyzeResult.missing_terms.map((t: CandidateTerm) => {
                  const edit = edits[t.ko_term];
                  if (!edit) return null;
                  return (
                    <tr key={t.ko_term}>
                      <td>{t.ko_term}</td>
                      <td className="hint">{t.suggested_translation}</td>
                      <td>
                        <input value={edit.en_term} onChange={(e) => updateEdit(t.ko_term, "en_term", e.target.value)} />
                      </td>
                      <td>
                        <input
                          value={edit.aliases}
                          onChange={(e) => updateEdit(t.ko_term, "aliases", e.target.value)}
                          placeholder="comma,separated"
                        />
                      </td>
                      <td>
                        {canRegister && <><label>
                          <input type="radio" name={`reg-${t.ko_term}`} checked={edit.register} onChange={() => updateEdit(t.ko_term, "register", true)} /> 단어장에 등록
                        </label>{" "}
                        <label>
                          <input type="radio" name={`reg-${t.ko_term}`} checked={!edit.register} onChange={() => updateEdit(t.ko_term, "register", false)} /> AI 임의 번역
                        </label></>}
                      </td>
                      <td>
                        {canRegister && <><select value={edit.type} disabled={!edit.register} onChange={(e) => updateEdit(t.ko_term, "type", e.target.value)}>
                          {(types.length ? types : [{ value: "General", label: "General" }]).map((o) => (
                            <option key={o.value} value={o.value}>{o.label}</option>
                          ))}
                        </select>
                        {edit.register && edit.type === "Internal" && (
                          <input
                            value={edit.description}
                            onChange={(e) => updateEdit(t.ko_term, "description", e.target.value)}
                            placeholder="설명"
                            style={{ marginTop: 4 }}
                          />
                        )}</>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <button className="btn btn-primary" onClick={handleSaveAndTranslate} disabled={busy || incomplete} style={{ marginTop: 12 }}>
            Save &amp; Translate
          </button>
          {incomplete && <p className="error-text">영문 표기와 설명(내부·기타)을 채워 주세요.</p>}
        </section>
      )}

      {blockedQuota && (
        <section className="card" style={{ marginTop: 16 }}>
          <h2 style={{ marginTop: 0, fontSize: 15 }}>이번 달 토큰 한도를 초과했습니다</h2>
          <p className="hint">
            사용량: {blockedQuota.used.toLocaleString()} / {(blockedQuota.limit + blockedQuota.bonus).toLocaleString()}
          </p>
          {quota?.pendingRequest ? (
            <p className="hint">이미 충전 요청이 대기 중입니다. 관리자 승인을 기다려주세요.</p>
          ) : (
            <>
              <label className="field">
                <span>요청 사유 (선택)</span>
                <input value={topUpNote} onChange={(e) => setTopUpNote(e.target.value)} placeholder="예: 이번 달 행사 공지 다수" />
              </label>
              <button className="btn btn-primary" onClick={handleRequestTopUp} disabled={requestingTopUp}>
                {requestingTopUp ? "요청 중..." : "충전 요청하기"}
              </button>
            </>
          )}
        </section>
      )}

      {translateResult && <TranslationPanel key={resultKey} result={translateResult} />}
    </main>
  );
}
