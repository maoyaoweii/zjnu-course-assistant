import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { planSections } from "../frontend/src/features/smart/planner.js";
import { loadPlannerKernel, waitForPlanner } from "../frontend/src/features/smart/plannerKernel.js";

const source = new URL("../frontend/src/features/smart/planner.wasm", import.meta.url);
const table = { currentCredit: 0, maxCredit: 8, entries: [] };
const section = (id, extra = {}) => ({
  kchId: "k" + id, courseName: "测试" + id, doJxbId: "选" + id, jxbId: "班" + id,
  slots: [[1, 1 + id % 7, 1 + id % 11]], selectedCount: 0, capacity: 30, creditValue: 1,
  ...extra,
});

function runs() {
  // A high-priority class is busy during two otherwise compatible alternatives.
  // Greedy seeds can lose a course, so a better Rust result must reach the caller.
  const cases = [
    [[section(0, { slots: [[1, 2, 2], [1, 3, 3]], priority: 100 }),
      ...Array.from({ length: 6 }, (_, i) => section(i + 1))], table],
    [Array.from({ length: 32 }, (_, i) => section(i)), table],
  ];
  let random = 7;
  const pick = n => {
    random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
    return Math.floor(random / 0x100000000 * n);
  };
  for (let trial = 0; trial < 50; trial++) {
    const rows = [];
    for (let c = 0, count = 6 + pick(11); c < count; c++) {
      for (let j = 0, variants = 1 + pick(3); j < variants; j++) {
        const day = 1 + pick(5), period = 1 + pick(7), n = rows.length;
        rows.push(section(c, {
          classNo: String(n), jxbId: "班" + n, doJxbId: "选" + n,
          courseName: "课程" + (pick(5) ? c : 0), groupId: ["A", "B", "", "C"][pick(4)],
          priority: pick(6) - 2, teacherName: pick(3) ? "甲" : "乙",
          creditValue: [0.1, 0.2, 0.5, 1, 2][pick(5)], selectedCount: pick(30),
          slots: Array.from({ length: 1 + pick(4) }, (_, w) => [w + 1, day, period]),
        }));
      }
    }
    cases.push([rows, table, { groupLimits: { A: 1.5, B: 2, C: 0.3 }, preferredTeacher: "乙",
      maxCourses: 2 + pick(7), maxCredits: 2 + pick(7) }]);
  }
  return cases;
}

test("Rust/Wasm and JS produce identical original rows, order, approximation and skip reasons", async () => {
  assert.equal(await loadPlannerKernel(new Uint8Array([0, 0, 0, 0])), false);
  assert.equal(await waitForPlanner(0), false);
  const samples = runs();
  const baseline = samples.map(args => planSections(...args));
  assert.ok(baseline.every(p => p.solver === "js"));
  const bytes = await readFile(source);
  assert.deepEqual(WebAssembly.Module.imports(await WebAssembly.compile(bytes)), []);
  assert.equal(await loadPlannerKernel(bytes), true);
  assert.equal(await waitForPlanner(), true);
  const native = samples.map(args => planSections(...args));
  assert.ok(native.every(p => p.solver === "rust"));
  assert.equal(native[0].chosen.length, 6);
  assert.equal(native[0].approximate, false);
  assert.equal(native[1].approximate, true);
  for (const [i, result] of native.entries()) {
    assert.deepEqual(result, { ...baseline[i], solver: "rust" });
    assert.ok(result.chosen.every((s, j) => s === baseline[i].chosen[j]));
  }

  const small = Array.from({ length: 6 }, (_, i) => section(i));
  for (const [rows, rules] of [
    [small.slice(0, 5)], [small, { maxCourses: 1 }],
    [[{ ...small[0], priority: 0.25 }, ...small.slice(1)]],
    [[{ ...small[0], capacity: 2 ** 32 }, ...small.slice(1)]],
    [Array.from({ length: 201 }, (_, i) => section(i))],
  ]) {
    assert.equal(planSections(rows, table, rules).solver, "js");
  }
});
