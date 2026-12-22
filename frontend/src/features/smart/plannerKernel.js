// Local-only, import-free Wasm. Start compilation without blocking login or network searches.
let kernel = null;
export async function loadPlannerKernel(bytes) {
  try {
    if (typeof WebAssembly === "undefined" || new Uint8Array(new Uint32Array([1]).buffer)[0] !== 1)
      return false;
    if (!bytes) {
      const response = await fetch(new URL("./planner.wasm?no-inline", import.meta.url));
      if (!response.ok) return false;
      bytes = await response.arrayBuffer();
    }
    const { instance } = await WebAssembly.instantiate(bytes, {});
    const { memory, buffer_ptr, buffer_words, search } = instance.exports;
    if (typeof search !== "function" || buffer_words() !== 262144) return false;
    kernel = { words: new Uint32Array(memory.buffer, buffer_ptr(), buffer_words()), search };
    return true;
  } catch {
    return false;
  }
}

export const plannerReady = typeof location !== "undefined" && /^https?:$/.test(location.protocol)
  ? loadPlannerKernel() : Promise.resolve(false);

export function waitForPlanner(maxWaitMs = 600) {
  if (kernel) return Promise.resolve(true);
  return new Promise(resolve => {
    const timer = setTimeout(() => resolve(false), Math.min(2000, Math.max(0, maxWaitMs)));
    plannerReady.then(loaded => { clearTimeout(timer); resolve(loaded); });
  });
}

const uint = n => Number.isInteger(n) && n >= 0 && n <= 0xffffffff;
const signed = n => Number.isInteger(n) && n >= -0x80000000 && n <= 0x7fffffff;

// Header: number of course bundles, count cap, credit budget, five seed scores.
// Then bundle offsets plus an end marker, followed by the bundles in JS traversal order.
// Each bundle starts with the minimum section cost. Each row uses eight fixed words
// plus one word per identity and meeting time. No course names or school IDs leave JS.
export function rustSearch(bundles, maxCount, budget, high) {
  if (!kernel || bundles.length < 6 || bundles.length > 200 || maxCount <= 1 ||
      !uint(budget) || !signed(high[2]) || !uint(high[4])) return null;
  const { words, search } = kernel;
  const groups = new Map(), ids = new Map();
  const cap = Math.min(maxCount, bundles.length);
  words.set([bundles.length, cap, budget, ...high]);
  let offset = 8, pos = 8 + bundles.length + 1, index = 0;
  for (const { choices, cost } of bundles) {
    words[offset++] = pos;
    words[pos++] = cost;
    for (const item of choices) {
      if (pos + 8 + item.keys.length > words.length || !uint(item.cost) ||
          !uint(item.limit) || !signed(item.priority) || !uint(item.seats)) return null;
      if (!groups.has(item.group)) groups.set(item.group, groups.size);
      if (groups.size > 4096) return null;
      words[pos++] = index++;
      words[pos++] = item.cost;
      words[pos++] = groups.get(item.group);
      words[pos++] = item.limit;
      words[pos++] = item.priority;
      words[pos++] = item.preferred;
      words[pos++] = item.seats;
      words[pos++] = item.keys.length;
      for (const key of item.keys) {
        let id = ids.get(key);
        if (id === undefined) {
          id = ids.size;
          if (id >= 32768) return null;
          ids.set(key, id);
        }
        words[pos++] = id;
      }
    }
  }
  words[offset] = pos;
  try {
    const status = search(pos) >>> 0;
    const count = status & 0xffff;
    if (count > cap || status > 0x10000 + cap) return null;
    return { indices: words.slice(0, count), approximate: Boolean(status & 0x10000) };
  } catch {
    kernel = null;
    return null;
  }
}
