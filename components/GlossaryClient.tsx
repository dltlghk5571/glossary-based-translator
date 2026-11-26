"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { addGlossaryType, createGlossaryTerm, errorText, listGlossary, listGlossaryTypes, listOrganizations } from "@/lib/api";
import { canCreateIn, canSetEssential, canUpload, isReviewer, type Actor } from "@/lib/permissions";
import type { GlossaryTerm, GlossaryTypeOption, OrganizationInfo } from "@/lib/types";
import TermTable from "@/components/TermTable";
import GlossaryUpload from "@/components/GlossaryUpload";

const emptyNewTerm = () => ({ korean: "", english: "", type: "General", aliases: "", description: "", essential: false });

const STATUS_FILTERS = [
  { value: "", label: "전체" },
  { value: "pending", label: "검수 대기" },
  { value: "approved", label: "승인" },
  { value: "rejected", label: "반려" },
];

export default function GlossaryClient({ actor }: { actor: Actor }) {
  const reviewer = isReviewer(actor);
  const [orgs, setOrgs] = useState<OrganizationInfo[]>([]);
  const [types, setTypes] = useState<GlossaryTypeOption[]>([]);
  // "" = 전체 (reviewer only); otherwise an organization id.
  const [book, setBook] = useState<string | null>(null);
  const [terms, setTerms] = useState<GlossaryTerm[]>([]);
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const qRef = useRef(""); // latest typed query: load() reads it so Enter, 검색, add and upload reloads all use it
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [newTerm, setNewTerm] = useState(emptyNewTerm());
  const [adding, setAdding] = useState(false);
  const [newType, setNewType] = useState({ value: "", label: "" });

  useEffect(() => {
    (async () => {
      try {
        const [o, t] = await Promise.all([listOrganizations(), listGlossaryTypes()]);
        setOrgs(o.organizations);
        setTypes(t.types);
        const own = actor.organizationId !== null && o.organizations.some((x) => x.id === actor.organizationId);
        setBook(reviewer ? "" : own ? String(actor.organizationId) : String(o.organizations.find((x) => x.kind === "common")?.id ?? ""));
      } catch (err) {
        setError(errorText(err));
      }
    })();
  }, [actor.organizationId, reviewer]);

  const load = useCallback(async () => {
    if (book === null) return;
    setLoading(true);
    setError("");
    try {
      const res = await listGlossary({
        organizationId: book ? Number(book) : undefined,
        status: reviewer ? status || undefined : undefined,
        q: qRef.current || undefined,
      });
      setTerms(res.terms);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [book, status, reviewer]);

  useEffect(() => {
    load();
  }, [load]);

  const selected = orgs.find((o) => String(o.id) === book);
  const canAdd = !!selected && canCreateIn(actor, selected);
  const common = orgs.find((o) => o.kind === "common");
  const reference = orgs.find((o) => o.kind === "reference");

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !newTerm.korean.trim() || !newTerm.english.trim()) return;
    setAdding(true);
    setError("");
    try {
      await createGlossaryTerm({
        organizationId: selected.id,
        korean: newTerm.korean.trim(),
        english: newTerm.english.trim(),
        type: newTerm.type,
        aliases: newTerm.aliases.trim(),
        description: newTerm.description.trim() || null,
        ...(canSetEssential(actor) ? { essential: newTerm.essential } : {}),
      });
      setNewTerm(emptyNewTerm());
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setAdding(false);
    }
  }

  async function handleAddType(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    try {
      const { type } = await addGlossaryType(newType.value.trim(), newType.label.trim());
      setTypes((prev) => [...prev, type]);
      setNewType({ value: "", label: "" });
    } catch (err) {
      setError(errorText(err));
    }
  }

  return (
    <main className="page">
      <div className="page-header">
        <div>
          <h1>단어장</h1>
          <p className="subtitle">번역 파이프라인이 강제 적용하는 공식 용어집입니다.</p>
        </div>
      </div>

      <section className="card">
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select value={book ?? ""} onChange={(e) => setBook(e.target.value)} style={{ width: "auto" }}>
            {reviewer && <option value="">전체</option>}
            {!reviewer && actor.organizationId !== null && <option value={actor.organizationId}>내 기구</option>}
            {common && <option value={common.id}>공통 단어장</option>}
            {reference && <option value={reference.id}>참고 단어장</option>}
            {reviewer &&
              orgs
                .filter((o) => o.kind === "org")
                .map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
          </select>
          {reviewer && (
            <select value={status} onChange={(e) => setStatus(e.target.value)} style={{ width: "auto" }}>
              {STATUS_FILTERS.map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          )}
          <input
            value={q}
            onChange={(e) => {
              qRef.current = e.target.value;
              setQ(e.target.value);
            }}
            onKeyDown={(e) => e.key === "Enter" && !e.nativeEvent.isComposing && load()}
            placeholder="국문/영문/다른 표기 검색"
            style={{ flex: 1, minWidth: 200 }}
          />
          <button className="btn" onClick={load}>
            검색
          </button>
          <button
            className="btn"
            onClick={async () => {
              const res = await fetch("/api/glossary/export", { method: "POST" });
              const blob = await res.blob();
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = "glossary_export.csv";
              a.click();
              URL.revokeObjectURL(url);
            }}
          >
            CSV 내보내기
          </button>
        </div>
      </section>

      {canUpload(actor) && (
        <GlossaryUpload
          key={String(reviewer ? (selected?.id ?? null) : "own")} // reset preview/decisions when the target book changes
          // Reviewers upload into the selected book; org_reviewers' book is decided server-side.
          organizationId={reviewer ? (selected && selected.kind !== "reference" ? selected.id : null) : undefined}
          types={types}
          onApplied={load}
        />
      )}

      {canAdd && (
        <section className="card" style={{ marginTop: 16 }}>
          <h2 style={{ marginTop: 0, fontSize: 15 }}>새 용어 추가</h2>
          <form onSubmit={handleAdd}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
              <label className="field" style={{ marginBottom: 0 }}>
                <span>국문</span>
                <input value={newTerm.korean} onChange={(e) => setNewTerm((t) => ({ ...t, korean: e.target.value }))} />
              </label>
              <label className="field" style={{ marginBottom: 0 }}>
                <span>영문</span>
                <input value={newTerm.english} onChange={(e) => setNewTerm((t) => ({ ...t, english: e.target.value }))} />
              </label>
              <label className="field" style={{ marginBottom: 0 }}>
                <span>Type</span>
                <select value={newTerm.type} onChange={(e) => setNewTerm((t) => ({ ...t, type: e.target.value }))}>
                  {types.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field" style={{ marginBottom: 0 }}>
                <span>다른 표기</span>
                <input
                  value={newTerm.aliases}
                  onChange={(e) => setNewTerm((t) => ({ ...t, aliases: e.target.value }))}
                  placeholder="쉼표로 구분"
                />
              </label>
              <label className="field" style={{ marginBottom: 0 }}>
                <span>설명{newTerm.type === "Internal" ? " (필수)" : ""}</span>
                <input value={newTerm.description} onChange={(e) => setNewTerm((t) => ({ ...t, description: e.target.value }))} />
              </label>
              {canSetEssential(actor) && (
                <label style={{ display: "flex", gap: 4, alignItems: "center", paddingBottom: 8 }}>
                  <input
                    type="checkbox"
                    checked={newTerm.essential || selected?.kind === "common"}
                    disabled={selected?.kind === "common"}
                    onChange={(e) => setNewTerm((t) => ({ ...t, essential: e.target.checked }))}
                  />
                  필수
                </label>
              )}
              <button
                type="submit"
                className="btn btn-primary"
                disabled={
                  adding ||
                  !newTerm.korean.trim() ||
                  !newTerm.english.trim() ||
                  (newTerm.type === "Internal" && !newTerm.description.trim())
                }
              >
                {adding ? "추가 중..." : "추가"}
              </button>
            </div>
          </form>
        </section>
      )}

      {reviewer && (
        <section className="card" style={{ marginTop: 16 }}>
          <h2 style={{ marginTop: 0, fontSize: 15 }}>Type 추가</h2>
          <form onSubmit={handleAddType} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label className="field" style={{ marginBottom: 0 }}>
              <span>값</span>
              <input value={newType.value} onChange={(e) => setNewType((t) => ({ ...t, value: e.target.value }))} placeholder="예: Event" />
            </label>
            <label className="field" style={{ marginBottom: 0 }}>
              <span>라벨</span>
              <input value={newType.label} onChange={(e) => setNewType((t) => ({ ...t, label: e.target.value }))} placeholder="예: 행사" />
            </label>
            <button type="submit" className="btn" disabled={!newType.value.trim() || !newType.label.trim()}>
              추가
            </button>
            <span className="hint">현재: {types.map((t) => t.label).join(", ")}</span>
          </form>
        </section>
      )}

      {error && <p className="error-text">{error}</p>}

      <section className="card" style={{ marginTop: 16 }}>
        {loading ? (
          <p className="hint">불러오는 중...</p>
        ) : (
          <TermTable
            terms={terms}
            actor={actor}
            types={types}
            showBook={book === ""}
            onChanged={(u) => setTerms((prev) => prev.map((t) => (t.id === u.id ? { ...t, ...u, organization: t.organization } : t)))}
            onDeleted={(id) => setTerms((prev) => prev.filter((t) => t.id !== id))}
            onError={setError}
          />
        )}
      </section>
    </main>
  );
}
