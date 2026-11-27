// Pure helpers for swapping a glossary term's English rendering inside a finished
// translation (the translate screen's toggles). No imports: tested with node --test.

export type TermSpan = { start: number; end: number; term: string };

const WORD_CHAR = /[A-Za-z0-9]/;

// Case-insensitive occurrences of each term; longer terms claim text first, spans never
// overlap, and a hit inside a longer word ("Committee" in "Committees") is skipped.
export function findTermSpans(text: string, terms: string[]): TermSpan[] {
  const unique = [...new Set(terms.filter((t) => t.trim() !== ""))].sort((a, b) => b.length - a.length);
  const lower = text.toLowerCase();
  const spans: TermSpan[] = [];
  for (const term of unique) {
    const needle = term.toLowerCase();
    for (let i = lower.indexOf(needle); i !== -1; i = lower.indexOf(needle, i + 1)) {
      const end = i + needle.length;
      if (WORD_CHAR.test(text[i - 1] ?? "") || WORD_CHAR.test(text[end] ?? "")) continue;
      if (spans.some((s) => i < s.end && end > s.start)) continue;
      spans.push({ start: i, end, term });
    }
  }
  return spans.sort((a, b) => a.start - b.start);
}

// Spans of the toggleable terms only, with every other applied glossary rendering claiming
// text too, so a toggle term inside another term's rendering is never offered or swapped.
export function findChoiceSpans(text: string, choiceTerms: string[], otherTerms: string[]): TermSpan[] {
  return findTermSpans(text, [...choiceTerms, ...otherTerms]).filter((s) => choiceTerms.includes(s.term));
}

// Replaces every span of `from` (as found among `terms`) with `to`; other text is untouched.
export function replaceTerm(text: string, terms: string[], from: string, to: string): string {
  let out = "";
  let cursor = 0;
  for (const s of findTermSpans(text, terms)) {
    if (s.term !== from) continue;
    out += text.slice(cursor, s.start) + to;
    cursor = s.end;
  }
  return out + text.slice(cursor);
}
