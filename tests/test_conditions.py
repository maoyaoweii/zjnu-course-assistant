"""Condition parsing with synthetic values only. Does not start the web service."""

import threading
import unittest
from unittest.mock import Mock

from jwxt.web.grab import GrabTaskMixin


class Conditions(unittest.TestCase):
    def setUp(self):
        self.grab = GrabTaskMixin()
        self.course = {"kchId": "A", "courseName": "Python class. 示例", "creditValue": 2.5}
        self.section = {
            "classNo": "01", "doJxbId": "id1", "teacherName": "教师甲", "sksj": "周一",
            "location": "教室一", "selectedCount": 18, "capacity": 20, "slots": [[1, 1, 2]],
        }
        self.conflicts = self.grab._build_conflict_context({"entries": []})

    def matches(self, condition, preview=False):
        return self.grab._eval_grab_expression(
            condition, {"id": 0}, self.course, self.section, self.conflicts, preview=preview
        )

    def test_default_selection_and_exclusions(self):
        condition = (
            '((course.categoryId == "0" and course.id == "A") or course.id == "B") '
            'and not (class.no == "02") and class.has_capacity and class.not_conflicts'
        )
        self.assertTrue(self.matches(condition))
        self.section["classNo"] = "02"
        self.assertFalse(self.matches(condition, preview=True))
        self.assertFalse(self.matches(condition))

    def test_field_comparisons_and_literal_collections(self):
        condition = (
            'course.categoryId == "0" and course.id in ["A", "B"] and '
            'class.no not in ("02", "03") and class.id in {"id1", "id2"} and '
            '"甲" in class.teacher and class.time == "周一" and "二" not in class.location'
        )
        self.assertTrue(self.matches(condition))
        self.assertEqual(self.grab._extract_scan_scope(condition), ({"0"}, {"A", "B"}))
        self.assertTrue(self.matches("1.5 < course.credit <= 3 and class.capacity - class.selected >= 2"))
        self.assertFalse(self.matches("class.capacity < class.selected + 1"))

    def test_quoted_text_is_not_rewritten(self):
        self.assertTrue(self.matches('"class." in course.name and class.no == "01"'))
        self.assertTrue(self.matches('course.name == "Python class. 示例" # class.no'))

    def test_dynamic_capacity_keeps_potential_matches_only_in_preview(self):
        self.section["selectedCount"] = 20
        for condition in ("class.has_capacity", "class.selected < class.capacity", "not (class.selected == 20)"):
            self.assertTrue(self.matches(condition, preview=True))
            self.assertFalse(self.matches(condition))
        self.assertFalse(self.matches('class.has_capacity and course.id == "C"', preview=True))
        self.assertTrue(self.matches('class.has_capacity or course.id == "C"', preview=True))
        self.conflicts["occupiedSlots"].add((1, 1, 2))
        self.assertFalse(self.matches("class.has_capacity and class.not_conflicts", preview=True))

    def test_nullable_credit_and_short_circuit(self):
        self.course["creditValue"] = None
        for preview in (True, False):
            self.assertTrue(self.matches("course.credit is None or course.credit > 0", preview))
            self.assertFalse(self.matches("course.credit is not None and course.credit > 0", preview))
            self.assertFalse(self.matches("course.credit > 0", preview))

    def test_invalid_conditions_rejected_before_reading_any_courses(self):
        grab = self.grab
        grab.lock = threading.RLock()
        grab._require_auth = Mock()
        grab.tree_state = Mock()
        grab.fetch_timetable = Mock()
        for condition in (
            None, "", " ", "course.id ==", "unknown", "class.missing", "course.name.length",
            'course.name[0] == "P"', "len(course.name) > 1", "True or course.name.lower()",
            "class.selected ** 2", "True if class.selected else False", "not " * 60 + "True",
            "1" * 65537,
        ):
            with self.subTest(condition=str(condition)[:42]):
                payload = {"context": {"type": "selection"}, "expression": condition}
                with self.assertRaises(ValueError):
                    grab.create_grab_task(payload)
        grab.tree_state.assert_not_called()
        grab.fetch_timetable.assert_not_called()
