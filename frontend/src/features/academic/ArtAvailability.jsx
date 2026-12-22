import { useEffect, useRef, useState } from "react";
import { useSnapshot } from "valtio";
import { ArrowUpRight, Search } from "lucide-react";
import { apiPost } from "../../api/client.js";
import { useAppContext } from "../../app/app-context.jsx";
import { state } from "../../app/state.js";
import { Button } from "../../components/ui/button";
import "./art-availability.css";
import { artCourseKind } from "./artGuide.js";

const pageLimit = 6;
const filters = { hasCapacity: ["1"], timeConflict: ["0"] };

async function queryArtCourses(categoryId, current) {
  const matches = new Map();
  let page = 1;
  for (let count = 1; count <= pageLimit; count++) {
    const data = await apiPost("/api/courses/search", { categoryId, page, filters });
    if (!current()) return null;
    if (!Array.isArray(data?.courses) || typeof data.hasMore !== "boolean"
      || (data.page != null && Number(data.page) !== page)) throw new Error("invalid page");
    for (const course of data.courses) {
      const name = course?.courseName?.trim();
      const code = String(course?.courseNo || course?.kchId || "").trim();
      if (!name || !code) throw new Error("incomplete course");
      const kind = artCourseKind(code, name);
      if (kind !== "unrelated") matches.set(code, { code, name, kind });
    }
    if (!data.hasMore || count === pageLimit) {
      return { courses: [...matches.values()], partial: data.hasMore, checkedAt: new Date() };
    }
    const next = Number(data.nextPage);
    if (!Number.isSafeInteger(next) || next <= page) throw new Error("invalid next page");
    page = next;
  }
}

async function openCourse(tree, categoryId, course) {
  // Keep the user's current search, filters and selection intact in their original tab.
  tree.createSearchTab();
  const tab = tree.activeCourseTab();
  tab.query = course.name;
  for (const key of Object.keys(tab.draftFilters)) {
    if (key !== "keyword") tab.draftFilters[key] = [...(filters[key] || [])];
  }
  await tree.runSearchTab(tab, false);
  if (tree.activeCourseTab() !== tab) return;
  tree.switchTab("tree");
  tree.toggleCategory(categoryId);
}

export function ArtAvailability() {
  const app = useAppContext();
  const snap = useSnapshot(state);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const active = useRef(false);
  useEffect(() => () => { active.current = false; }, []);

  async function check() {
    if (active.current) return;
    const account = state.bootstrap;
    const categoryId = state.categories.find(c => c.name === "通识选修课")?.id;
    setResult(null);
    setError("");
    if (!account?.authenticated) return app.showError({ status: 401 });
    if (categoryId == null) return setError("未找到通识选修课分类，请先在课程树核对可选课程。");
    active.current = true;
    setBusy(true);
    const current = () => active.current && state.bootstrap === account;
    try {
      const data = await queryArtCourses(categoryId, current);
      if (data && current()) setResult({ ...data, categoryId });
    } catch (e) {
      if (!current()) return;
      if (e?.status === 401 || ["session_expired", "unauthorized"].includes(e?.code)) app.showError(e);
      else setError("本次查询未完成，暂时无法确认余量。请稍后重试。");
    } finally {
      if (current()) setBusy(false);
      active.current = false;
    }
  }

  const [allArts, setAllArts] = useState(false);
  const visible = (result?.courses || []).filter(c => allArts || c.kind !== "other");
  return <div className="art-availability">
    <div className="art-availability-actions">
      <Button type="button" variant="outline" size="sm" disabled={busy || !snap.bootstrap?.authenticated}
        onClick={check}><Search aria-hidden="true" />{busy ? "正在查询…" : "查鉴赏课余量"}</Button>
      {result && <time dateTime={result.checkedAt.toISOString()}>
        查询于 {result.checkedAt.toLocaleTimeString("zh-CN", { hour12: false })}
      </time>}
    </div>
    {error && <div role="alert">{error}</div>}
    {result && <div role="status">
      {result.partial && <div>仅查前 {pageLimit} 页，后续课程待核对。</div>}
      <label className="flex gap-2 items-center mb-1"><input type="checkbox" checked={allArts} onChange={e => setAllArts(e.target.checked)} />也显示其他艺术素养课</label>
      {visible.length === 0 ? <div>暂未找到有余量且无冲突的{allArts ? "艺术素养课" : "鉴赏课"}</div>
        : <ul>{visible.map(course => <li key={course.code}>
          <button type="button" title="在课程树新标签中查询" onClick={() => openCourse(app.tree, result.categoryId, course).catch(app.showError)}>
            <span>{course.name}{course.kind === "unknown" && "（分类待核）"}</span><code>{course.code}</code><ArrowUpRight size={14} aria-label="前往课程树" />
          </button>
        </li>)}</ul>}
    </div>}
    <div className="art-availability-note">按 2026–2027 学年第二学期手册核对课号。只查余量，选课前请确认分项和上课时间。</div>
  </div>;
}
