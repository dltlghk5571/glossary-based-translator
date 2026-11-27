import unittest

import glossary_manager as gm


def row(ko, en, kind, status="approved", essential=False, aliases="", org_id=None, org_name="", is_own=False):
    return {"ko_term": ko, "en_term": en, "book_kind": kind, "status": status,
            "essential": essential, "aliases": aliases,
            "org_id": org_id, "org_name": org_name, "is_own": is_own}


class GlossaryPriorityTests(unittest.TestCase):
    def test_rank_table(self):
        self.assertEqual(gm.term_rank(row("a", "A", "common", essential=True)), 1)
        self.assertEqual(gm.term_rank(row("a", "A", "org", essential=True)), 2)
        self.assertEqual(gm.term_rank(row("a", "A", "org", status="pending", essential=True)), 2)
        self.assertEqual(gm.term_rank(row("a", "A", "org")), 3)
        self.assertEqual(gm.term_rank(row("a", "A", "org", status="pending")), 3)
        self.assertEqual(gm.term_rank(row("a", "A", "reference", status="pending")), 4)
        self.assertIsNone(gm.term_rank(row("a", "A", "org", status="rejected")))

    def test_own_org_wins_same_tier_and_partner_order_breaks_ties(self):
        rows = [row("새터", "New Student Orientation", "org", org_id=31, org_name="전산학부 학생회"),
                row("새터", "Freshmen Orientation", "org", org_id=1, org_name="중앙집행위원회", is_own=True)]
        self.assertEqual(gm.resolve_glossary(rows, (31,))[0]["en_term"], "Freshmen Orientation")

    def test_partner_essential_beats_own_non_essential_without_toggle(self):
        rows = [row("새터", "Own", "org", org_id=1, is_own=True),
                row("새터", "Partner", "org", essential=True, org_id=31, org_name="전산학부 학생회")]
        self.assertEqual(gm.resolve_glossary(rows, (31,))[0]["en_term"], "Partner")
        self.assertEqual(gm.term_choices(rows, ["새터"], (31,)), [])

    def test_term_choices_same_tier_conflict(self):
        rows = [row("새터", "Freshmen Orientation", "org", org_id=1, org_name="중앙집행위원회", is_own=True),
                row("새터", "New Student Orientation", "org", status="pending", org_id=31, org_name="전산학부 학생회"),
                row("새터", "freshmen orientation ", "org", org_id=17, org_name="기계공학과 학생회")]
        self.assertEqual(gm.term_choices(rows, ["새터"], (31, 17)), [{
            "ko_term": "새터", "current": "Freshmen Orientation",
            "options": [{"en_term": "Freshmen Orientation", "org_name": "중앙집행위원회"},
                        {"en_term": "New Student Orientation", "org_name": "전산학부 학생회"}]}])

    def test_no_toggle_for_common_or_when_english_agrees(self):
        common = [row("총학", "UA", "common", essential=True), row("총학", "Other", "org", essential=True, org_id=31)]
        same = [row("총학", "UA", "org", org_id=1, is_own=True), row("총학", "ua", "org", org_id=31)]
        self.assertEqual(gm.term_choices(common, ["총학"], (31,)), [])
        self.assertEqual(gm.term_choices(same, ["총학"], (31,)), [])

    def test_orgless_account_defaults_to_first_picked_partner(self):
        rows = [row("새터", "B", "org", org_id=17, org_name="기계"), row("새터", "A", "org", org_id=31, org_name="전산")]
        self.assertEqual(gm.resolve_glossary(rows, (31, 17))[0]["en_term"], "A")
        self.assertEqual(gm.term_choices(rows, ["새터"], (31, 17))[0]["current"], "A")

    def test_no_partners_means_no_choices(self):
        rows = [row("새터", "A", "org", org_id=1, is_own=True), row("새터", "B", "reference")]
        self.assertEqual(gm.term_choices(rows, ["새터"]), [])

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
