"""Read-only glossary access for the web backoffice's analyze/translate endpoints.

Glossary CRUD (create/update/export) now lives in the Next.js app (lib/prisma.ts,
app/api/glossary/**) via Prisma -- Prisma's migrations are the single source of
truth for the "Glossary" table's schema. This module only reads that same table
with raw SQL, aliased back to glossary_manager.REQUIRED_COLUMNS shape so it drops
straight into gm.match_terms() / gm.find_glossary_entry() unchanged.
"""
from db import get_connection

_SELECT_COLUMNS = """
    g.id,
    g.korean AS ko_term,
    g.english AS en_term,
    g.type,
    g.aliases,
    g."usageNote" AS usage_note,
    g.status,
    g.source,
    g."lastContext" AS last_context,
    g.essential,
    o.kind AS book_kind,
    o.id AS org_id,
    o.name AS org_name
"""


def fetch_type_values():
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute('SELECT value FROM "GlossaryType" ORDER BY "sortOrder"')
            return [r["value"] if isinstance(r, dict) else r[0] for r in cur.fetchall()]


def fetch_glossary_rows(user_id=None, partner_org_ids=()):
    """Common + reference books, the user's own organization book, and any partner
    organization books (kind='org' only). Includes rejected rows (missing-term
    detection); resolve_glossary drops them."""
    with get_connection() as conn:
        with conn.cursor() as cur:
            cur.execute(
                f"""WITH me AS (SELECT "organizationId" AS org FROM "User" WHERE id = %s)
                    SELECT {_SELECT_COLUMNS},
                           COALESCE(g."organizationId" = (SELECT org FROM me), false) AS is_own
                    FROM "Glossary" g
                    JOIN "Organization" o ON o.id = g."organizationId"
                    WHERE o.kind IN ('common', 'reference')
                       OR g."organizationId" = (SELECT org FROM me)
                       OR (o.kind = 'org' AND o.id = ANY(%s::int[]))
                    ORDER BY g.korean""",
                (user_id, list(partner_org_ids)),
            )
            return cur.fetchall()
