"use client";

import { useState, type ReactNode } from "react";
import type { TermChoice, TranslateResult } from "@/lib/types";
import { findChoiceSpans, replaceTerm } from "@/lib/term-swap";

export default function TranslationPanel({ result }: { result: TranslateResult }) {
  const [copied, setCopied] = useState(false);
  // Toggled text and each conflicting term's current rendering -- local to this result, never saved.
  const [text, setText] = useState(result.translation);
  const [current, setCurrent] = useState<Record<string, string>>(() =>
    Object.fromEntries((result.term_choices ?? []).map((c) => [c.ko_term, c.current])),
  );
  const [open, setOpen] = useState<number | null>(null); // start offset of the clicked occurrence

  const choices = result.term_choices ?? [];
  const terms = Object.values(current);
  // Other applied renderings (common terms etc.) claim their text so a toggle never edits inside them.
  const blockers = (result.applied_terms ?? []).filter((t) => !terms.includes(t));
  const spans = findChoiceSpans(text, terms, blockers);
  const koByTerm: Record<string, string> = Object.fromEntries(Object.entries(current).map(([ko, en]) => [en, ko]));
  const choiceByKo: Record<string, TermChoice> = Object.fromEntries(choices.map((c) => [c.ko_term, c]));
  const unfound = choices.filter((c) => !spans.some((s) => s.term === current[c.ko_term]));

  function pick(ko: string, en: string) {
    setText(replaceTerm(text, [...terms, ...blockers], current[ko], en));
    setCurrent({ ...current, [ko]: en });
    setOpen(null);
  }

  async function copyOutput() {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  const pieces: ReactNode[] = [];
  let cursor = 0;
  for (const sp of spans) {
    const ko = koByTerm[sp.term];
    const choice = choiceByKo[ko];
    pieces.push(text.slice(cursor, sp.start));
    pieces.push(
      <span key={sp.start} style={{ position: "relative" }}>
        <button
          type="button"
          onClick={() => setOpen(open === sp.start ? null : sp.start)}
          aria-expanded={open === sp.start}
          title={`${ko} — 다른 표기 선택`}
          style={{
            font: "inherit",
            color: "inherit",
            background: "none",
            border: 0,
            padding: 0,
            cursor: "pointer",
            textDecoration: "underline dotted var(--primary)",
            textUnderlineOffset: 3,
          }}
        >
          {text.slice(sp.start, sp.end)}
        </button>
        {open === sp.start && choice && (
          <span
            onKeyDown={(e) => e.key === "Escape" && setOpen(null)}
            style={{
              position: "absolute",
              top: "100%",
              left: 0,
              zIndex: 10,
              minWidth: 240,
              padding: 8,
              whiteSpace: "normal",
              background: "var(--surface)",
              border: "1px solid var(--border)",
              borderRadius: "var(--radius)",
              boxShadow: "var(--shadow)",
            }}
          >
            {choice.options.map((o) => {
              const selected = o.en_term === current[ko];
              return (
                <button
                  key={o.en_term}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => pick(ko, o.en_term)}
                  style={{ display: "block", width: "100%", textAlign: "left", marginTop: 4, fontWeight: selected ? 700 : 400 }}
                >
                  {selected ? "✓ " : ""}
                  {o.en_term} <span className="hint">· {o.org_name}</span>
                </button>
              );
            })}
          </span>
        )}
      </span>,
    );
    cursor = sp.end;
  }
  pieces.push(text.slice(cursor));

  return (
    <section className="card" style={{ marginTop: 20 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 10 }}>
        <h2 style={{ margin: 0, fontSize: 15 }}>Translation</h2>
        <button className="btn btn-sm" onClick={copyOutput}>
          {copied ? "Copied!" : "Copy output"}
        </button>
      </div>
      <pre className="output-block">{pieces}</pre>

      {unfound.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <h3 style={{ fontSize: 13, margin: "0 0 6px" }}>위치를 찾지 못한 용어</h3>
          <p className="hint" style={{ margin: "0 0 6px" }}>
            번역문에서 이 표기를 찾지 못했어요. 필요하면 직접 고쳐 주세요.
          </p>
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            {unfound.map((c) => (
              <li key={c.ko_term} style={{ fontSize: 14 }}>
                {c.ko_term}: {c.options.map((o) => `${o.en_term} (${o.org_name})`).join(" / ")}
              </li>
            ))}
          </ul>
        </div>
      )}

      {result.warnings.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <h3 style={{ fontSize: 13, margin: "0 0 6px", color: "var(--warning)" }}>Warnings</h3>
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            {result.warnings.map((w, i) => (
              <li key={i} style={{ color: "var(--warning)", fontSize: 14 }}>
                {w}
              </li>
            ))}
          </ul>
        </div>
      )}

      {result.audit_report.violations.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <h3 style={{ fontSize: 13, margin: "0 0 6px", color: "var(--danger)" }}>Glossary Violations</h3>
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            {result.audit_report.violations.map((v, i) => (
              <li key={i} style={{ color: "var(--danger)", fontSize: 14 }}>
                [{v.ko_term || "?"}] {v.issue} (expected: {v.required_en_term || "-"}, found: {v.found || "-"})
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
