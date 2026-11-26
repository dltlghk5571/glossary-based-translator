import unittest

import glossary_manager as gm


def row(ko, en, kind, status="approved", essential=False, aliases=""):
    return {"ko_term": ko, "en_term": en, "book_kind": kind, "status": status,
            "essential": essential, "aliases": aliases}


class GlossaryPriorityTests(unittest.TestCase):
    def test_rank_table(self):
        self.assertEqual(gm.term_rank(row("a", "A", "common", essential=True)), 1)
        self.assertEqual(gm.term_rank(row("a", "A", "common")), 1)
        self.assertEqual(gm.term_rank(row("a", "A", "org", essential=True)), 2)
        self.assertEqual(gm.term_rank(row("a", "A", "org")), 3)
        self.assertEqual(gm.term_rank(row("a", "A", "org", status="pending")), 4)
        self.assertEqual(gm.term_rank(row("a", "A", "org", status="pending", essential=True)), 4)
        self.assertEqual(gm.term_rank(row("a", "A", "reference")), 5)
        self.assertEqual(gm.term_rank(row("a", "A", "reference", status="pending")), 5)
        self.assertIsNone(gm.term_rank(row("a", "A", "org", status="rejected")))
        self.assertIsNone(gm.term_rank(row("a", "A", "common", status="rejected")))

    def test_same_korean_keeps_highest_rank(self):
        out = gm.resolve_glossary([row("회장", "Chair", "reference"),
                                   row("회장", "President", "common", essential=True),
                                   row("회장", "Head", "org", status="pending")])
        self.assertEqual([(r["ko_term"], r["en_term"]) for r in out], [("회장", "President")])

    def test_rejected_rows_are_dropped(self):
        self.assertEqual(gm.resolve_glossary([row("a", "A", "org", status="rejected")]), [])

    def test_lower_rank_alias_does_not_beat_higher_rank_korean(self):
        rows = gm.resolve_glossary([row("총학생회 약칭", "Ref Term", "reference", aliases="총학"),
                                    row("총학", "Undergraduate Student Council", "common", essential=True)])
        m = gm.match_terms("총학 공지", rows)
        self.assertEqual(m[0]["en_term"], "Undergraduate Student Council")

    def test_higher_rank_alias_beats_lower_rank_korean(self):
        rows = gm.resolve_glossary([row("총학", "Student Council (ref)", "reference"),
                                    row("총학생회", "Undergraduate Student Council", "common",
                                        essential=True, aliases="총학")])
        m = gm.match_terms("총학 공지", rows)
        self.assertEqual(m[0]["en_term"], "Undergraduate Student Council")

    def test_pending_org_term_is_matched(self):
        m = gm.match_terms("신조어 등장", gm.resolve_glossary([row("신조어", "New Term", "org", status="pending")]))
        self.assertEqual(m[0]["en_term"], "New Term")

    def test_match_terms_skips_rejected_and_deprecated(self):
        for st in ("rejected", "deprecated"):
            self.assertEqual(gm.match_terms("신조어", [row("신조어", "X", "org", status=st)]), [])


if __name__ == "__main__":
    unittest.main()
