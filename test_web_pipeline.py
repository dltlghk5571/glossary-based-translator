import json
import unittest
from unittest.mock import patch

import web_pipeline

GLOSSARY = [
    {
        "ko_term": "중앙운영위원회", "en_term": "Central Steering Committee",
        "type": "Organization", "aliases": "중운위",
        "usage_note": "", "status": "approved", "source": "user", "last_context": "",
        "book_kind": "common", "essential": True,
    },
]


def stub_generate_fns(term_extraction_response="[]", translation_response="", repair_response=None):
    return {
        "term_extraction": lambda prompt: term_extraction_response,
        "translation": lambda prompt: translation_response,
        "repair": lambda prompt: repair_response if repair_response is not None else translation_response,
    }


def org_row(ko, en, org_id, org_name, is_own=False):
    return {**GLOSSARY[0], "ko_term": ko, "en_term": en, "aliases": "", "book_kind": "org",
            "essential": False, "org_id": org_id, "org_name": org_name, "is_own": is_own}


PARTNER_ROWS = [
    org_row("중앙운영위원회", "Central Steering Committee", 1, "중앙집행위원회", is_own=True),
    org_row("중앙운영위원회", "Central Operative Committee", 31, "전산학부 학생회"),
]


class AnalyzeTextTests(unittest.TestCase):
    def setUp(self):
        import prompts
        p = patch("web_pipeline.db_glossary.fetch_type_values", return_value=prompts.DEFAULT_TYPE_VALUES)
        p.start()
        self.addCleanup(p.stop)

    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_rejected_term_is_neither_missing_nor_matched(self, mock_generate_fns, mock_fetch):
        mock_fetch.return_value = [{**GLOSSARY[0], "ko_term": "신조어", "en_term": "X", "aliases": "",
                                    "book_kind": "org", "status": "rejected", "essential": False}]
        term_extraction_json = json.dumps([
            {"ko_term": "신조어", "type": "General", "context_sentence": "신조어가 등장했다.",
             "suggested_translation": "New Term", "priority": "high"}
        ], ensure_ascii=False)
        mock_generate_fns.return_value = stub_generate_fns(term_extraction_response=term_extraction_json)

        result = web_pipeline.analyze_text("신조어 등장")

        self.assertEqual(result["missing_terms"], [])
        self.assertEqual(result["matched_terms"], [])

    @patch("web_pipeline.db_translations.insert_translation")
    @patch("web_pipeline.db_users.record_usage")
    @patch("web_pipeline.db_users.get_quota", return_value={"suspended": False, "remaining": 5})
    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_user_id_is_passed_to_fetch(self, mock_generate_fns, mock_fetch, *_):
        mock_fetch.return_value = GLOSSARY
        mock_generate_fns.return_value = stub_generate_fns(translation_response="ok")

        web_pipeline.translate_text("안녕", user_id=7)

        mock_fetch.assert_called_once_with(7, ())

    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_detects_missing_high_priority_term(self, mock_generate_fns, mock_fetch):
        mock_fetch.return_value = GLOSSARY
        term_extraction_json = json.dumps([
            {"ko_term": "신조어", "type": "General", "context_sentence": "신조어가 등장했다.",
             "suggested_translation": "New Term", "priority": "high"}
        ], ensure_ascii=False)
        mock_generate_fns.return_value = stub_generate_fns(term_extraction_response=term_extraction_json)

        result = web_pipeline.analyze_text("중앙운영위원회와 신조어가 등장했다.")

        self.assertEqual(len(result["matched_terms"]), 1)
        self.assertEqual(result["matched_terms"][0]["ko_term"], "중앙운영위원회")
        self.assertEqual([t["ko_term"] for t in result["missing_terms"]], ["신조어"])

    @patch("web_pipeline.db_users.get_quota")
    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_blocks_when_quota_exhausted(self, mock_generate_fns, mock_fetch, mock_get_quota):
        mock_fetch.return_value = GLOSSARY
        mock_get_quota.return_value = {"limit": 1000, "used": 1000, "bonus": 0, "remaining": 0, "suspended": False}
        generate_fns = stub_generate_fns()
        mock_generate_fns.return_value = generate_fns

        with self.assertRaises(web_pipeline.QuotaExceededError) as ctx:
            web_pipeline.analyze_text("중앙운영위원회", user_id=1)

        self.assertEqual(ctx.exception.quota["remaining"], 0)
        mock_generate_fns.assert_not_called()

    @patch("web_pipeline.db_users.get_quota")
    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_blocks_when_suspended(self, mock_generate_fns, mock_fetch, mock_get_quota):
        mock_fetch.return_value = GLOSSARY
        mock_get_quota.return_value = {"limit": 1000, "used": 0, "bonus": 0, "remaining": 1000, "suspended": True}

        with self.assertRaises(web_pipeline.AccountSuspendedError):
            web_pipeline.analyze_text("중앙운영위원회", user_id=1)

        mock_generate_fns.assert_not_called()

    @patch("web_pipeline.db_users.get_quota")
    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_no_user_id_skips_quota_check(self, mock_generate_fns, mock_fetch, mock_get_quota):
        mock_fetch.return_value = GLOSSARY
        mock_generate_fns.return_value = stub_generate_fns()

        web_pipeline.analyze_text("중앙운영위원회")  # no user_id -- should not touch quota at all

        mock_get_quota.assert_not_called()


class PartnerOrgTests(unittest.TestCase):
    def setUp(self):
        import prompts
        p = patch("web_pipeline.db_glossary.fetch_type_values", return_value=prompts.DEFAULT_TYPE_VALUES)
        p.start()
        self.addCleanup(p.stop)

    @patch("web_pipeline.db_translations.insert_translation")
    @patch("web_pipeline.db_users.record_usage")
    @patch("web_pipeline.db_users.get_quota", return_value={"suspended": False, "remaining": 5})
    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_translate_returns_term_choices(self, mock_generate_fns, mock_fetch, *_):
        mock_fetch.return_value = PARTNER_ROWS
        mock_generate_fns.return_value = stub_generate_fns(translation_response="The __TERM_001__ met.")

        result = web_pipeline.translate_text("중앙운영위원회", user_id=7, partner_org_ids=(31,))

        mock_fetch.assert_called_once_with(7, (31,))
        self.assertEqual(result["translation"], "The Central Steering Committee met.")
        self.assertEqual(result["applied_terms"], ["Central Steering Committee"])
        self.assertEqual(result["term_choices"], [{
            "ko_term": "중앙운영위원회", "current": "Central Steering Committee",
            "options": [{"en_term": "Central Steering Committee", "org_name": "중앙집행위원회"},
                        {"en_term": "Central Operative Committee", "org_name": "전산학부 학생회"}]}])

    @patch("web_pipeline.db_users.record_usage")
    @patch("web_pipeline.db_users.get_quota", return_value={"suspended": False, "remaining": 5})
    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_partner_term_is_not_missing(self, mock_generate_fns, mock_fetch, *_):
        mock_fetch.return_value = [org_row("새터", "Orientation", 31, "전산학부 학생회")]
        term_extraction_json = json.dumps([
            {"ko_term": "새터", "type": "General", "context_sentence": "새터가 열린다.",
             "suggested_translation": "OT", "priority": "high"}
        ], ensure_ascii=False)
        mock_generate_fns.return_value = stub_generate_fns(term_extraction_response=term_extraction_json)

        result = web_pipeline.analyze_text("새터가 열린다.", user_id=7, partner_org_ids=(31,))

        mock_fetch.assert_called_once_with(7, (31,))
        self.assertEqual(result["missing_terms"], [])


class TranslateTextTests(unittest.TestCase):
    @patch("web_pipeline.db_translations.insert_translation")
    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    @patch("web_pipeline.db_users.get_quota")
    def test_protects_and_restores_glossary_term(self, mock_get_quota, mock_generate_fns, mock_fetch, mock_insert):
        mock_get_quota.return_value = {"limit": 1000, "used": 0, "bonus": 0, "remaining": 1000, "suspended": False}
        mock_fetch.return_value = GLOSSARY
        mock_generate_fns.return_value = stub_generate_fns(
            translation_response="The __TERM_001__ met today."
        )

        result = web_pipeline.translate_text("중앙운영위원회는 오늘 회의를 열었다.", user_id=7)

        self.assertIn("Central Steering Committee", result["translation"])
        self.assertNotIn("__TERM_001__", result["translation"])
        self.assertFalse(result["audit_report"]["has_violation"])
        mock_insert.assert_called_once()
        self.assertEqual(mock_insert.call_args.kwargs["user_id"], 7)
        self.assertEqual(
            mock_insert.call_args.kwargs["matched_terms"],
            [{"ko_term": "중앙운영위원회", "en_term": "Central Steering Committee"}],
        )

    @patch("web_pipeline.db_translations.insert_translation")
    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_repairs_dropped_glossary_term(self, mock_generate_fns, mock_fetch, mock_insert):
        mock_fetch.return_value = GLOSSARY
        mock_generate_fns.return_value = stub_generate_fns(
            translation_response="The committee met today.",  # placeholder dropped -> violation
            repair_response="The Central Steering Committee met today.",
        )

        result = web_pipeline.translate_text("중앙운영위원회는 오늘 회의를 열었다.")

        self.assertIn("Central Steering Committee", result["translation"])
        self.assertFalse(result["audit_report"]["has_violation"])
        mock_insert.assert_called_once()

    @patch("web_pipeline.db_users.get_quota")
    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_blocks_when_quota_exhausted(self, mock_generate_fns, mock_fetch, mock_get_quota):
        mock_fetch.return_value = GLOSSARY
        mock_get_quota.return_value = {"limit": 1000, "used": 1000, "bonus": 0, "remaining": 0, "suspended": False}

        with self.assertRaises(web_pipeline.QuotaExceededError):
            web_pipeline.translate_text("중앙운영위원회는 오늘 회의를 열었다.", user_id=1)

        mock_generate_fns.assert_not_called()

    @patch("web_pipeline.db_users.get_quota")
    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_blocks_when_suspended(self, mock_generate_fns, mock_fetch, mock_get_quota):
        mock_fetch.return_value = GLOSSARY
        mock_get_quota.return_value = {"limit": 1000, "used": 0, "bonus": 0, "remaining": 1000, "suspended": True}

        with self.assertRaises(web_pipeline.AccountSuspendedError):
            web_pipeline.translate_text("중앙운영위원회는 오늘 회의를 열었다.", user_id=1)

        mock_generate_fns.assert_not_called()

    @patch("web_pipeline.db_users.record_usage")
    @patch("web_pipeline.db_users.get_quota")
    @patch("web_pipeline.db_translations.insert_translation")
    @patch("web_pipeline.db_glossary.fetch_glossary_rows")
    @patch("web_pipeline.build_generate_fns")
    def test_records_usage_after_successful_translation(
        self, mock_generate_fns, mock_fetch, mock_insert, mock_get_quota, mock_record_usage
    ):
        mock_fetch.return_value = GLOSSARY
        mock_get_quota.return_value = {"limit": 1000, "used": 0, "bonus": 0, "remaining": 1000, "suspended": False}

        def fake_build_generate_fns(usage_tracker=None):
            if usage_tracker is not None:
                usage_tracker["input_tokens"] = 42
                usage_tracker["output_tokens"] = 8
            return stub_generate_fns(translation_response="The __TERM_001__ met today.")

        mock_generate_fns.side_effect = fake_build_generate_fns

        web_pipeline.translate_text("중앙운영위원회는 오늘 회의를 열었다.", user_id=1)

        mock_record_usage.assert_called_once_with(1, 42, 8)


if __name__ == "__main__":
    unittest.main()
