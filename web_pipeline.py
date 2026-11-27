"""Functional web API for the backoffice's /api/analyze and /api/translate --
explicit steps instead of the CLI's interrupt()-driven human-in-the-loop.

Reuses the same pure logic as translation_graph.py's node closures
(term_extractor, glossary_manager, audit, prompts) but reads the glossary from
Postgres (db_glossary.py) instead of glossary.csv, since Vercel's filesystem
is read-only at runtime. Glossary CRUD itself (create/update/export) lives in
the Next.js app via Prisma -- see app/api/glossary/**.
"""
import glossary_manager as gm
import term_extractor
import audit as audit_mod
import db_glossary
import db_translations
import db_users
from prompts import build_translation_prompt
from llm_providers import build_generate_fns

MAX_REPAIRS = 2


class QuotaExceededError(Exception):
    def __init__(self, quota):
        super().__init__(f"Token quota exhausted: {quota['used']}/{quota['limit']} used, {quota['remaining']} remaining")
        self.quota = quota


class AccountSuspendedError(Exception):
    def __init__(self):
        super().__init__("This account is suspended.")


def _detect_missing_terms(candidate_terms, glossary):
    missing = []
    seen_ko = set()
    for cand in candidate_terms:
        ko_term = cand.get("ko_term", "").strip()
        if not ko_term or ko_term in seen_ko:
            continue
        seen_ko.add(ko_term)

        if gm.find_glossary_entry(glossary, ko_term) is not None:
            continue
        is_alias = any(
            ko_term in gm.split_aliases(row.get("aliases", "")) for row in glossary
        )
        if is_alias:
            continue
        missing.append(cand)
    return missing


def _protect_glossary_terms(text, glossary):
    matches = gm.match_terms(text, glossary)
    placeholder_map = {}
    pieces = []
    cursor = 0
    counter = 1
    for m in sorted(matches, key=lambda x: x["start"]):
        if m["start"] < cursor:
            continue
        placeholder = f"__TERM_{counter:03d}__"
        placeholder_map[placeholder] = m["en_term"]
        pieces.append(text[cursor:m["start"]])
        pieces.append(placeholder)
        cursor = m["end"]
        counter += 1
    pieces.append(text[cursor:])
    return "".join(pieces), placeholder_map, matches


def analyze_text(text, user_id=None, partner_org_ids=()):
    """Step 1: extract candidate terms, match against the glossary, surface
    missing ones for the user to fill in (saved as org pending terms via
    POST /api/glossary/suggest)."""
    if user_id is not None:
        quota = db_users.get_quota(user_id)
        if quota["suspended"]:
            raise AccountSuspendedError()
        if quota["remaining"] <= 0:
            raise QuotaExceededError(quota)

    all_rows = db_glossary.fetch_glossary_rows(user_id, partner_org_ids)
    active = gm.resolve_glossary(all_rows, partner_org_ids)
    usage = {}
    generate_fns = build_generate_fns(usage_tracker=usage)

    candidate_terms = term_extractor.extract_candidate_terms(
        text, generate_fns["term_extraction"], type_values=db_glossary.fetch_type_values())
    matched_terms = gm.match_terms(text, active)
    # all_rows (incl. rejected/lower-rank) so already-known terms aren't asked for again.
    missing_terms = _detect_missing_terms(candidate_terms, all_rows)

    if user_id is not None:
        try:
            db_users.record_usage(user_id, usage.get("input_tokens", 0), usage.get("output_tokens", 0))
        except Exception:
            import logging
            logging.getLogger(__name__).exception("record_usage failed for user_id=%s after a successful analyze", user_id)

    return {
        "candidate_terms": candidate_terms,
        "matched_terms": matched_terms,
        "missing_terms": missing_terms,
        "warnings": [],
    }


def translate_text(text, user_id=None, partner_org_ids=()):
    """Step 2: protect glossary terms, translate, restore, audit, repair --
    same sequence as translation_graph.py's post-glossary-update nodes.
    Persists a Translation row (source/output text, warnings, glossary terms
    applied, token usage, user_id) for the backoffice's audit trail."""
    if user_id is not None:
        quota = db_users.get_quota(user_id)
        if quota["suspended"]:
            raise AccountSuspendedError()
        if quota["remaining"] <= 0:
            raise QuotaExceededError(quota)

    all_rows = db_glossary.fetch_glossary_rows(user_id, partner_org_ids)
    active = gm.resolve_glossary(all_rows, partner_org_ids)
    usage = {}
    generate_fns = build_generate_fns(usage_tracker=usage)

    protected_text, placeholder_map, matches = _protect_glossary_terms(text, active)
    translation_draft = generate_fns["translation"](build_translation_prompt(protected_text)).strip()

    final_translation = translation_draft
    for placeholder, en_term in placeholder_map.items():
        final_translation = final_translation.replace(placeholder, en_term)

    audit_report = audit_mod.audit_translation(text, active, placeholder_map, translation_draft, final_translation)

    repair_count = 0
    while audit_report["has_violation"] and repair_count < MAX_REPAIRS:
        final_translation = audit_mod.repair_translation(
            generate_fns["repair"], text, final_translation, audit_report["violations"]
        )
        repair_count += 1
        audit_report = audit_mod.audit_translation(text, active, placeholder_map, translation_draft, final_translation)

    warnings = []
    if audit_report.get("has_violation"):
        warnings.append(f"Glossary violations remained after {repair_count} repair attempt(s).")
    warnings.extend(audit_report.get("format_warnings", []))

    matched_terms = [{"ko_term": m["ko_term"], "en_term": m["en_term"]} for m in matches]
    db_translations.insert_translation(
        source_text=text,
        translated_text=final_translation,
        warnings=warnings,
        matched_terms=matched_terms,
        input_tokens=usage.get("input_tokens"),
        output_tokens=usage.get("output_tokens"),
        user_id=user_id,
    )

    if user_id is not None:
        try:
            db_users.record_usage(user_id, usage.get("input_tokens"), usage.get("output_tokens"))
        except Exception:
            import logging
            logging.getLogger(__name__).exception("record_usage failed for user_id=%s after a successful translation", user_id)

    return {
        "translation": final_translation,
        "audit_report": audit_report,
        "warnings": warnings,
        # Every applied rendering, so the result screen never swaps text inside another glossary term.
        "applied_terms": sorted(set(placeholder_map.values())),
        "term_choices": gm.term_choices(all_rows, list(dict.fromkeys(m["ko_term"] for m in matches)), partner_org_ids),
    }
