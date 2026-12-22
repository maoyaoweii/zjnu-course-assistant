import test from "node:test";
import assert from "node:assert/strict";
import { fields, filterRows, gradesCsv, summarize } from "./records.js";

const first = {
  kch: "A1", name: "示例", academicYear: "2024-2025", term: "1", courseNature: "必修",
  score: "0", scoreValue: 0, gradePoint: 0, creditValue: 2, statusType: "failed",
};
const retake = { ...first, term: "2", score: "93", scoreValue: 93, gradePoint: 4, statusType: "passed" };
const other = { ...retake, kch: "A2", score: "60", scoreValue: 60, gradePoint: 1, creditValue: 1 };

test("preserves attempts while removing repeats within each selection", () => {
  const rows = [first, retake, other];
  const full = summarize(rows);
  assert.equal(full.repeats, 1);
  assert.equal(full.omitted.get(first), "重复修读");
  assert.deepEqual(full.average, { value: 82, credits: 3, count: 2 });
  assert.deepEqual(full.gpa, { value: 3, credits: 3, count: 2 });
  const selected = filterRows(rows, { semester: fields.semester(first) });
  assert.equal(summarize(selected).average.value, 0);
  assert.equal(summarize(selected).gpa.value, 0);
  const mixedId = summarize([{ ...first, kchId: "C1", kch: "" }, { ...retake, kchId: "C1" }]);
  assert.equal(mixedId.repeats, 1);
  assert.equal(mixedId.average.value, 93);
  assert.deepEqual(filterRows(rows, { query: "a1 示例", score: "90–100", nature: "必修", credits: "2 学分" }), [retake]);
});

test("separate denominators, no inferred credits, marks or points", () => {
  const missing = [
    { ...first, creditValue: 0 }, { ...first, kch: "B", creditValue: null },
    { ...other, statusType: "unknown" }, { ...other, kch: "" },
  ];
  assert.equal(summarize(missing).gpa.value, null);
  assert.equal(summarize(missing).average.value, null);
  const result = summarize([
    { ...retake, score: "优秀", scoreValue: null }, { ...other, gradePoint: null },
  ]);
  assert.deepEqual(result.gpa, { value: 4, credits: 2, count: 1 });
  assert.deepEqual(result.average, { value: 60, credits: 1, count: 1 });
});

test("CSV preserves source and escapes formula-like values and delimiters", () => {
  const row = { ...retake, name: '=HYPERLINK("example")', courseNature: "中,文", termUncertain: true };
  assert.deepEqual(filterRows([retake, row], { semester: fields.semester(row) }), [row]);
  const csv = gradesCsv([row], new Map(), "培养方案");
  assert.equal(csv[0], "\uFEFF");
  assert.ok(csv.includes("\"'="));
  assert.ok(csv.includes('""example""'));
  assert.ok(csv.includes('"中,文"'));
  assert.ok(csv.includes("培养方案"));
  assert.ok(csv.includes("待核对"));
});
