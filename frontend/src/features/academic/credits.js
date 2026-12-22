export function asCredit(value) {
  if ((typeof value !== "number" && typeof value !== "string") || String(value).trim() === "") return null;
  const amount = Number(value);
  return Number.isFinite(amount) && amount >= 0 ? amount : null;
}

function validPlan(node) {
  return asCredit(node.requiredCredit) > 0 && asCredit(node.earnedCredit) !== null;
}

export function academicCreditSummary(nodes = []) {
  const plans = nodes.filter(validPlan);
  // Ancillary roots (other courses and recognition records) have no credit fields.
  if (plans.length !== 1 || nodes.some(n => !validPlan(n) && (asCredit(n.requiredCredit) > 0 ||
      (asCredit(n.requiredCredit) === null && n.children?.length)))) return null;
  const root = plans[0];
  const earned = asCredit(root.earnedCredit);
  const required = asCredit(root.requiredCredit);
  const remaining = Number(Math.max(0, required - earned).toFixed(6));
  const warnings = [];
  function inspect(node) {
    const children = node.children || [];
    const outstanding = children.flatMap(inspect);
    if (node.passed !== false) return outstanding;
    const have = asCredit(node.earnedCredit);
    const need = asCredit(node.requiredCredit);
    if (need === null || have === null || (need === 0 && !outstanding.length)) return outstanding;
    if (have >= need) {
      if (need > 0) warnings.push({ name: node.name, gaps: outstanding });
      return [];
    }
    return outstanding.length ? outstanding : [node.name + " " + have + "/" + need];
  }
  inspect(root);
  return { plan: root.name || "培养方案", earned, required, remaining,
    percent: Number((earned * 100 / required).toFixed(1)),
    passed: root.passed === true && !remaining && !warnings.length, warnings };
}

export function exportCreditData(status, loaded) {
  function select(object, keys) {
    return Object.fromEntries(keys.map(k => [k, object?.[k]]));
  }
  function nodeData(node) {
    const entry = select(node, ["name", "earnedCredit", "requiredCredit", "passed", "creditStatusText"]);
    entry.children = (node.children || []).map(nodeData);
    const courses = Array.isArray(loaded[node.id]) ? loaded[node.id] : node.courses;
    if (node.isLeaf && (Array.isArray(loaded[node.id]) || courses?.length || status.complete)) {
      entry.courses = (courses || []).map(c => select(c, ["name", "creditText", "status", "courseNature", "suggestedYear", "suggestedTerm"]));
    } else if (node.isLeaf) entry.detailUnavailable = true;
    return entry;
  }
  return { updatedAt: status.updatedAt, nodes: status.nodes.map(nodeData),
    summary: select(status.summary, ["planTotalCourses", "planPassedCourses", "planFailedCourses", "planUnstartedCourses", "planStudyingCourses"]) };
}
