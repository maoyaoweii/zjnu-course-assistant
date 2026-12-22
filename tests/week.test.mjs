import { test } from "node:test";
import assert from "node:assert/strict";
import {
  addDays, arrangeWeek, calendarNote, dateKey, defaultTerm, monthDay,
  parsePeriods, schoolCalendar, schoolDate, validMonday, weekOf,
} from "../frontend/src/features/term/week.js";

// 校历使用教学周，第一学期的实践周同样计入。
// https://www.zjnu.edu.cn/2026/0528/c11111a555345/page.htm
const autumn = "2026-09-07";
const spring = "2027-02-22";

test("both terms include the entire first and nineteenth weeks, excluding vacations", () => {
  for (const [id, start, end] of [
    ["2026-1", autumn, "2027-01-17"],
    ["2026-2", spring, "2027-07-04"],
  ]) {
    assert.equal(schoolCalendar[id], start);
    assert.equal(weekOf(start, addDays(start, -1)), 0);
    assert.equal(weekOf(start, start), 1);
    assert.equal(weekOf(start, addDays(start, 6)), 1);
    assert.equal(weekOf(start, addDays(start, 7)), 2);
    assert.equal(weekOf(start, end), 19);
    assert.equal(weekOf(start, addDays(end, 1)), 0);
  }
  assert.equal(weekOf(autumn, "2026-12-22"), 16);
  assert.equal(weekOf(spring, "2027-04-19"), 9);
  assert.equal(weekOf("", "2026-12-22"), 0);
  assert.equal(weekOf(autumn, "2027-01-18", 20), 20);
  assert.equal(weekOf(autumn, "2027-01-25", 20), 0);
});

test("the local week changes at Beijing midnight even when UTC is still Sunday", () => {
  const before = schoolDate(Date.parse("2026-12-20T15:59:59.999Z"));
  const after = schoolDate(Date.parse("2026-12-20T16:00:00Z"));
  assert.equal(before, "2026-12-20");
  assert.equal(after, "2026-12-21");
  assert.equal(weekOf(autumn, before), 15);
  assert.equal(weekOf(autumn, after), 16);
  assert.equal(schoolDate(Date.parse("2026-12-31T08:00:00-08:00")), "2027-01-01");
  assert.equal(addDays("2028-02-28", 1), "2028-02-29");
  assert.equal(monthDay(addDays("2026-12-31", 1)), "1月1日");
});

test("the academic year rolls over in September and January is still first term", () => {
  for (const date of [autumn, "2026-12-31", "2027-01-17"]) {
    assert.deepEqual(defaultTerm(date), { year: "2026", term: "1" });
  }
  for (const date of [spring, "2027-07-04", "2027-08-31"]) {
    assert.deepEqual(defaultTerm(date), { year: "2026", term: "2" });
  }
  assert.deepEqual(defaultTerm("2027-09-01"), { year: "2027", term: "1" });
  assert.notEqual(dateKey("2026-1"), dateKey("2026-2"));
  assert.notEqual(dateKey("2026-1"), dateKey("2027-1"));
});

test("a custom start must be a real Monday within the term's start window", () => {
  assert.ok(validMonday("2026-08-31", "2026-1"));
  assert.ok(validMonday("2027-03-01", "2026-2"));
  for (const value of ["", null, "2026-9-7", "2026-09-08", "2026-07-27", "2026-11-02", spring]) {
    assert.equal(validMonday(value, "2026-1"), false, String(value));
  }
  // Date.parse normalizes this impossible date to Monday, March 1.
  for (const value of ["2027-02-29", "2027-05-03", autumn]) {
    assert.equal(validMonday(value, "2026-2"), false, value);
  }
});

test("official notes follow the published calendar only, including makeup days and finals", () => {
  assert.match(calendarNote("2026-1", autumn, 1), /实践/);
  assert.match(calendarNote("2026-1", autumn, 2), /周五/);
  assert.match(calendarNote("2026-1", autumn, 3), /中秋/);
  assert.match(calendarNote("2026-1", autumn, 4), /国庆/);
  assert.match(calendarNote("2026-1", autumn, 5), /周二/);
  assert.match(calendarNote("2026-1", autumn, 19), /考试/);
  assert.match(calendarNote("2026-2", spring, 17), /考试/);
  assert.match(calendarNote("2026-2", spring, 19), /实践/);
  assert.equal(calendarNote("2026-1", "2026-09-14", 2), "");
  assert.equal(calendarNote("2026-2", "", 19), "");
  assert.equal(calendarNote("2027-1", "2027-09-06", 2), "");
});

test("periods normalize punctuation and merge only consecutive or overlapping ranges", () => {
  assert.deepEqual(parsePeriods("第１０节至第１３节； ４～５节、1-2，2，3节"), [
    { start: 1, end: 5 }, { start: 10, end: 13 },
  ]);
  assert.deepEqual(parsePeriods("第6—7节, 1–3, 2-4, 9"), [
    { start: 1, end: 4 }, { start: 6, end: 7 }, { start: 9, end: 9 },
  ]);
});

test("unknown or partially parsed periods never create a plausible but incomplete slot", () => {
  for (const value of ["", null, "待定", "0", "5-3", "1-25", "1 3", "1,,3", "1-2,14", "1-2,另行通知", "1、4-",
    "星期一第3节", "12:30", "第1-2节{1-16周}"]) {
    assert.deepEqual(parsePeriods(value), [], String(value));
  }
});

const lesson = (name, weekday, periods, weeks = [1]) =>
  Object.freeze({ name, weekday, periods, weeks: Object.freeze(weeks) });

test("odd and even week classes stay separate while the full term retains both", () => {
  const odd = lesson("单周", 7, "10-13", [1, 3, 5]);
  const even = lesson("双周", 7, "10-13", [2, 4, 6]);
  const rows = Object.freeze([odd, even]);
  assert.deepEqual(arrangeWeek(rows, 3).scheduled, [odd]);
  assert.deepEqual(arrangeWeek(rows, 4).scheduled, [even]);
  assert.deepEqual(arrangeWeek(rows, 7).scheduled, []);
  const all = arrangeWeek(rows, 0);
  assert.deepEqual(all.scheduled, rows);
  assert.equal(all.days.length, 7);
  assert.equal(all.days[6].length, 2);
  assert.equal(all.days[0].length, 0);
});

test("missing week, day or period stays pending without leaking classes from other weeks", () => {
  const unknownWeek = lesson("实践", 1, "1-2", []);
  const unscheduled = lesson("线上", 0, "", []);
  const unknownTime = lesson("调课", 5, "3-4,待定");
  const invalidDay = lesson("时间待确认", 8, "6");
  const otherWeek = lesson("下周待定", 0, "", [2]);
  const pending = [unknownWeek, unscheduled, unknownTime, invalidDay];
  const rows = [...pending, otherWeek];
  const result = arrangeWeek(rows, 1);
  assert.deepEqual(result.pending, pending);
  assert.deepEqual(result.scheduled, []);
  assert.deepEqual(result.days.flat(), []);
  assert.deepEqual(result.groups.flat(), []);
  assert.deepEqual(arrangeWeek(rows, 2).pending, [unknownWeek, unscheduled, otherWeek]);
  assert.deepEqual(arrangeWeek(rows, 0).pending, rows);
});

test("transitive collisions share one block while adjacent slots and other days stay separate", () => {
  const a = lesson("甲", 1, "1-2");
  const b = lesson("乙", 1, "2-3");
  const c = lesson("丙", 1, "3-4");
  const d = lesson("丁", 1, "5");
  const e = lesson("戊", 2, "1-2");
  const rows = Object.freeze([d, c, a, e, b]);
  const { groups, scheduled } = arrangeWeek(rows, 1);
  assert.deepEqual(scheduled, rows);
  assert.deepEqual(groups[0].map(g => [g.start, g.end, g.slots.map(s => s.item)]), [
    [1, 4, [a, b, c]], [5, 5, [d]],
  ]);
  assert.deepEqual(groups[1][0].slots.map(s => s.item), [e]);
});

test("a split meeting keeps its gap and counts once even when another class collides", () => {
  const split = lesson("实验", 3, "1-2, 6-9");
  const middle = lesson("通识", 3, "3-5");
  const nested = lesson("选修", 3, "7");
  const { scheduled, groups, days } = arrangeWeek([split, middle, nested], 1);
  assert.equal(scheduled.length, 3);
  assert.equal(days[2].length, 4);
  assert.deepEqual(groups[2].map(g => [g.start, g.end, g.slots.length]), [
    [1, 2, 1], [3, 5, 1], [6, 9, 2],
  ]);
  assert.equal(days[2][0].item, split);
  assert.equal(days[2][2].item, split);
});
