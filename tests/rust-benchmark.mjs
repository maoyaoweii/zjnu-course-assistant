// Run from the project root with bun tests/rust-benchmark.mjs.
// No network, school data, artificial sleep or timing assertions.
import { readFile } from "node:fs/promises";
import assert from "node:assert/strict";
import { loadPlannerKernel } from "../frontend/src/features/smart/plannerKernel.js";
import { planSections } from "../frontend/src/features/smart/planner.js";

const table = { currentCredit: 12, maxCredit: 28, entries: [] };
const filters = { groupLimits: { "0": 2, "1": 3, "2": 3 }, preferredTeacher: "乙" };
const iterations = 25;
function catalog(courses, variants) {
  return Array.from({ length: courses * variants }, (_, i) => {
    const c = Math.floor(i / variants);
    return {
      kchId: "k" + c, courseName: "测试课" + c, doJxbId: "选" + i, jxbId: "班" + i,
      selectedCount: (i * 13) % 30, capacity: 30, creditValue: c % 5 ? 1 : 1.5, groupId: String(c % 3),
      priority: Number(c % 7 === 0), teacherName: i % 3 === 0 ? "甲" : "乙",
      slots: Array.from({ length: 32 }, (_, s) =>
        [1 + (s >> 1), 1 + (Math.floor(i / 5) * 7) % 5, 1 + (i % 5) * 2 + (s % 2)]),
    };
  });
}
function measure(rows, solver) {
  let result;
  const elapsed = [];
  for (let i = 0; i < 6 + iterations; i++) {
    const before = performance.now();
    result = planSections(rows, table, filters);
    const took = performance.now() - before;
    if (i >= 6) elapsed.push(took);
    assert.equal(result.solver, solver);
  }
  elapsed.sort((a, b) => a - b);
  return { result, median: elapsed[Math.floor(iterations / 2)], p90: elapsed[Math.floor(iterations * 0.9)] };
}
const cases = [catalog(8, 2), catalog(48, 3), catalog(100, 4)];
const baseline = cases.map(rows => measure(rows, "js"));
assert.equal(await loadPlannerKernel(await readFile(new URL(
  "../frontend/src/features/smart/planner.wasm", import.meta.url))), true);
for (const [i, rows] of cases.entries()) {
  const js = baseline[i], wasm = measure(rows, "rust");
  assert.deepEqual(wasm.result, { ...js.result, solver: "rust" });
  console.log(JSON.stringify({
    sections: rows.length, samples: iterations, approximate: wasm.result.approximate,
    jsMedianMs: +js.median.toFixed(3), rustMedianMs: +wasm.median.toFixed(3),
    jsP90Ms: +js.p90.toFixed(3), rustP90Ms: +wasm.p90.toFixed(3),
    medianSpeedup: +(js.median / wasm.median).toFixed(2),
  }));
}
