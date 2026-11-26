"use client";

import { useState } from "react";
import { deleteGlossaryTerm, errorText, reviewGlossaryTerm, updateGlossaryTerm } from "@/lib/api";
import { canSetEssential, canWriteTerm, isReviewer, type Actor, type BookKind } from "@/lib/permissions";
import type { GlossaryTerm, GlossaryTypeOption } from "@/lib/types";
import { typeLabel } from "@/components/CollisionChoices";

const STATUS_LABEL: Record<string, string> = { pending: "검수 대기", approved: "승인", rejected: "반려" };

type Draft = { english: string; type: string; aliases: string; usageNote: string; description: string; essential: boolean };

export default function TermTable({
  terms,
  actor,
  types,
  showBook,
  onChanged,
  onDeleted,
  onError,
}: {
  terms: GlossaryTerm[];
  actor: Actor;
  types: GlossaryTypeOption[];
  showBook: boolean;
  onChanged: (term: GlossaryTerm) => void;
  onDeleted: (id: number) => void;
  onError: (message: string) => void;
}) {
  const reviewer = isReviewer(actor);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  async function run(term: GlossaryTerm, fn: () => Promise<void>) {
    setBusyId(term.id);
    onError("");
    try {
      await fn();
    } catch (err) {
      onError(errorText(err));
    } finally {
      setBusyId(null);
    }
  }

  function startEdit(term: GlossaryTerm) {
    setEditingId(term.id);
    setDraft({
      english: term.english,
      type: term.type,
      aliases: term.aliases,
      usageNote: term.usageNote,
      description: term.description ?? "",
      essential: term.essential,
    });
  }

  const save = (term: GlossaryTerm) =>
    run(term, async () => {
      if (!draft) return;
      const { essential, ...rest } = draft;
      const { term: updated } = await updateGlossaryTerm(term.id, {
        ...rest,
        description: rest.description.trim() || null,
        ...(canSetEssential(actor) ? { essential } : {}),
      });
      onChanged(updated);
      setEditingId(null);
    });

  const review = (term: GlossaryTerm, action: "approve" | "reject") =>
    run(term, async () => onChanged((await reviewGlossaryTerm(term.id, action)).term));

  const remove = (term: GlossaryTerm) => {
    if (!confirm(`'${term.korean}' 용어를 삭제할까요? 되돌릴 수 없습니다.`)) return;
    return run(term, async () => {
      await deleteGlossaryTerm(term.id);
      onDeleted(term.id);
    });
  };

  if (terms.length === 0) {
    return <p className="hint">용어가 없습니다.</p>;
  }

  const set = (patch: Partial<Draft>) => setDraft((d) => (d ? { ...d, ...patch } : d));

  return (
    <div className="table-wrap">
      <table className="table">
        <thead>
          <tr>
            <th>국문</th>
            <th>영문</th>
            <th>Type</th>
            <th>다른 표기</th>
            <th>설명</th>
            <th>필수</th>
            {showBook && <th>단어장</th>}
            {reviewer && <th>상태</th>}
            <th></th>
          </tr>
        </thead>
        <tbody>
          {terms.map((term) => {
            const writable = canWriteTerm(actor, {
              organizationId: term.organizationId,
              bookKind: (term.organization?.kind ?? "org") as BookKind,
              essential: term.essential,
            });
            const snapshot = reviewer ? (term.approvedSnapshot as { english?: string } | null | undefined) : null;
            const d = editingId === term.id ? draft : null;
            return (
              <tr key={term.id}>
                <td>{term.korean}</td>
                <td>
                  {d ? (
                    <input value={d.english} onChange={(e) => set({ english: e.target.value })} />
                  ) : (
                    <>
                      {term.english}
                      {snapshot?.english && <div className="hint">수정 전: {snapshot.english}</div>}
                    </>
                  )}
                </td>
                <td className="hint">
                  {d ? (
                    <select value={d.type} onChange={(e) => set({ type: e.target.value })}>
                      {types.map((t) => (
                        <option key={t.value} value={t.value}>
                          {t.label}
                        </option>
                      ))}
                    </select>
                  ) : (
                    typeLabel(types, term.type)
                  )}
                </td>
                <td>{d ? <input value={d.aliases} onChange={(e) => set({ aliases: e.target.value })} /> : term.aliases}</td>
                <td>
                  {d ? (
                    <input
                      value={d.description}
                      onChange={(e) => set({ description: e.target.value })}
                      placeholder={d.type === "Internal" ? "설명 (필수)" : "설명"}
                    />
                  ) : (
                    term.description
                  )}
                </td>
                <td>
                  {d && canSetEssential(actor) ? (
                    <input type="checkbox" checked={d.essential} onChange={(e) => set({ essential: e.target.checked })} />
                  ) : (
                    term.essential && <span className="badge badge-essential">필수</span>
                  )}
                </td>
                {showBook && <td className="hint">{term.organization?.name}</td>}
                {reviewer && (
                  <td>
                    {term.status && <span className={`badge badge-${term.status}`}>{STATUS_LABEL[term.status] ?? term.status}</span>}
                  </td>
                )}
                <td>
                  {d ? (
                    <div className="btn-row">
                      <button className="btn btn-sm btn-primary" onClick={() => save(term)} disabled={busyId === term.id}>
                        저장
                      </button>
                      <button className="btn btn-sm" onClick={() => setEditingId(null)}>
                        취소
                      </button>
                    </div>
                  ) : (
                    <div className="btn-row">
                      {writable && (
                        <>
                          <button className="btn btn-sm" onClick={() => startEdit(term)}>
                            편집
                          </button>
                          <button className="btn btn-sm btn-danger" onClick={() => remove(term)} disabled={busyId === term.id}>
                            삭제
                          </button>
                        </>
                      )}
                      {reviewer && term.status === "pending" && (
                        <>
                          <button className="btn btn-sm" onClick={() => review(term, "approve")} disabled={busyId === term.id}>
                            승인
                          </button>
                          <button className="btn btn-sm btn-danger" onClick={() => review(term, "reject")} disabled={busyId === term.id}>
                            반려
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
