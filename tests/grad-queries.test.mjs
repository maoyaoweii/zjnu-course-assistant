import test from "node:test";
import assert from "node:assert/strict";
import { gradQueries } from "../frontend/src/features/academic/gradQueries.js";

test("graduation query entries cover 体测/心理/讲座 and use official links", () => {
  const keys = gradQueries.map(q => q.key);
  assert.deepEqual(keys, ["tice", "xinli", "lecture"]);
  for (const q of gradQueries) {
    assert.ok(q.title && q.rule, q.key + " must have title and rule");
    assert.ok(q.items.length >= 1);
    for (const it of q.items) {
      assert.ok(it.label);
      if (it.url) assert.match(it.url, /^https?:\/\//);
    }
    assert.ok(q.sources.length >= 1);
    for (const s of q.sources) assert.match(s.url, /^https?:\/\//);
  }
  const tice = gradQueries.find(q => q.key === "tice");
  assert.equal(tice.items[0].url, "http://10.1.68.14/");
});
