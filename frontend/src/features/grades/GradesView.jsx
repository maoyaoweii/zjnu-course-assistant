import { useCallback, useEffect, useRef, useState } from "react";
import { useSnapshot } from "valtio";
import { ArrowDown, ArrowUp, ArrowUpDown, Download, FilterX, RefreshCw } from "lucide-react";
import { apiGet } from "../../api/client.js";
import { useAppContext } from "../../app/app-context.jsx";
import { state } from "../../app/state.js";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Table, TableHeader, TableHead, TableRow, TableBody, TableCell } from "../../components/ui/table";
import { fields, filterRows, gradesCsv, scoreBands, statuses, summarize, termLabel } from "./records.js";
import "./grades.css";

const labels = { semester: "全部学期", nature: "课程性质", credits: "全部学分", score: "全部成绩" };
const sortKeys = { semester: "学期", creditValue: "学分", scoreValue: "成绩", gradePoint: "绩点" };
const collator = new Intl.Collator("zh-CN", { numeric: true });

function Filters({ rows, filters, setFilters }) {
  function update(key, value) {
    setFilters({ ...filters, [key]: value });
  }
  return (
    <div className="grades-filters" role="search" aria-label="筛选成绩">
      <Input size="sm" type="search" aria-label="搜索课程、课程号或成绩" placeholder="课程、课程号或成绩"
        value={filters.query || ""} onChange={event => update("query", event.target.value)} />
      {Object.entries(fields).map(([key, get]) => {
        const choices = new Set(rows.map(get));
        const options = key === "score" ? scoreBands.filter(item => choices.has(item))
          : [...choices].sort(collator.compare);
        if (key === "semester") options.reverse();
        return <select key={key} aria-label={labels[key]} value={filters[key] || ""}
          onChange={event => update(key, event.target.value)}>
          <option value="">{labels[key]}</option>
          {options.map(o => <option key={o} value={o}>{o}</option>)}
        </select>;
      })}
      <Button variant="ghost" size="icon-sm" aria-label="清空筛选" title="清空筛选"
        disabled={!Object.values(filters).some(Boolean)} onClick={() => setFilters({})}>
        <FilterX aria-hidden="true" />
      </Button>
    </div>
  );
}

function Metric({ title, metric, total }) {
  return <div>
    <span>{title}</span>
    <strong>{metric.value?.toFixed(2) ?? "—"}</strong>
    <small>计入 {metric.count}/{total} 门 · {metric.credits} 学分</small>
  </div>;
}

function Summary({ summary, rows, total, academic, serverGpa }) {
  const { count, repeats, omitted, gpa, average } = summary;
  return <>
    <div className="grades-summary" aria-live="polite">
      <div>
        <span>筛选结果</span>
        <strong>{rows.length}<small> / {total} 条</small></strong>
        <small>去重并排除待核对项后 {count} 门</small>
      </div>
      <Metric title="加权均分" metric={average} total={count} />
      <Metric title="估算 GPA" metric={gpa} total={count} />
    </div>
    <details className="grades-method">
      <summary>统计口径 · {repeats} 条重复修读，{omitted.size - repeats} 条待核对
        {serverGpa != null && serverGpa !== "" && <span>学业情况总 GPA {serverGpa}（不随筛选变化）</span>}
      </summary>
      <p>只统计筛选范围内的记录。同一课程号或课程 ID 保留最高百分制成绩，分数相同或都没有时取较高绩点。课程号和 ID 均缺失、状态待核对的记录不计入。“已记分”表示有成绩，教务未明确是否通过。</p>
      <p>均分和 GPA 分别按「成绩或绩点 × 学分」的总和除以计入学分。只用正学分，均分只含 0 至 100 的数字成绩，GPA 只用教务返回的数字绩点。未通过的有效成绩也计入。缺项不补零，结果仅供参考。</p>
      {academic && <p>培养方案仅含已加载的已修、未通过课程。缺少单次成绩时显示最高成绩。标有“待核对”的学期可能来自建议修读时间，筛选时与已确认的学期分开列出。</p>}
    </details>
  </>;
}

function download(rows, omitted, source) {
  const url = URL.createObjectURL(new Blob([gradesCsv(rows, omitted, source)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = source + "-成绩明细.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function sorted(rows, { key, direction }) {
  const value = row => key === "semester" ? (row.termUncertain || !row.academicYear ? null : termLabel(row)) : row[key];
  return [...rows].sort((a, b) => {
    const first = value(a), second = value(b);
    if (first == null || second == null) return Number(first == null) - Number(second == null);
    return direction * (key === "semester" ? collator.compare(first, second) : first - second);
  });
}

function GradeTable({ rows, omitted, sort, onSort }) {
  return <Table className="grades-table" aria-label="成绩明细">
    <TableHeader><TableRow>
      <TableHead>课程 / 性质</TableHead>
      {Object.entries(sortKeys).map(([key, label]) => {
        const current = sort.key === key;
        const Icon = !current ? ArrowUpDown : sort.direction < 0 ? ArrowDown : ArrowUp;
        return <TableHead key={key} aria-sort={!current ? "none" : sort.direction < 0 ? "descending" : "ascending"}>
          <button onClick={() => onSort({ key, direction: current ? -sort.direction : -1 })}>
            {label}<Icon aria-hidden="true" size={12} />
          </button>
        </TableHead>;
      })}
      <TableHead>状态</TableHead>
    </TableRow></TableHeader>
    <TableBody>
      {rows.map((row, index) => <TableRow key={index}>
        <TableCell>{row.name || "未提供课程名"}
          <small>{[row.kch || row.kchId, row.courseNature, row.examType].filter(Boolean).join(" · ")}</small>
        </TableCell>
        <TableCell>{termLabel(row)}{row.termUncertain && <small>学期待核对</small>}</TableCell>
        <TableCell>{row.creditValue ?? "—"}</TableCell>
        <TableCell><strong>{row.score || "—"}</strong></TableCell>
        <TableCell>{row.gradePoint ?? "—"}</TableCell>
        <TableCell>
          <Badge variant={({ passed: "success", failed: "error", recorded: "info" })[row.statusType] || "secondary"}>
            {statuses[row.statusType] || "待核对"}
          </Badge>
          {omitted.has(row) && <small>{omitted.get(row)} · 未计</small>}
        </TableCell>
      </TableRow>)}
    </TableBody>
  </Table>;
}

export function GradesView() {
  const app = useAppContext();
  const snap = useSnapshot(state);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [filters, setFilters] = useState({});
  const [sort, setSort] = useState({ key: "semester", direction: -1 });
  const ticket = useRef(0);
  const load = useCallback(async (action = "initial") => {
    const account = state.bootstrap;
    if (!account?.authenticated) return;
    const id = ++ticket.current;
    const current = () => id === ticket.current && state.bootstrap === account;
    setBusy(action);
    setError("");
    try {
      if (action === "plan") {
        await app.academic.refreshAcademicStatus(false, true);
        if (!current()) return;
        if (state.academicError) setError(state.academicError);
      }
      const result = await apiGet("/api/grades" + (action === "refresh" ? "?refresh=1" : ""));
      if (!current()) return;
      if (!Array.isArray(result?.items)) throw new Error();
      setData(result);
      setFilters(previous => Object.fromEntries(Object.entries(previous)
        .filter(([key, value]) => key === "query" || result.items.some(row => fields[key](row) === value))));
    } catch (e) {
      if (!current()) return;
      if (e?.status === 401 || ["unauthorized", "session_expired"].includes(e?.code)) {
        setData(null);
        app.showError(e);
      } else {
        setError("暂时无法加载成绩，请检查连接后重试。");
      }
    } finally {
      if (current()) setBusy("");
    }
  }, [app]);
  useEffect(() => {
    load();
    return () => { ticket.current++; };
  }, [load]);

  const academic = data?.source === "academic";
  const source = academic ? "培养方案" : "教务成绩";
  const all = data?.items || [];
  const filtered = filterRows(all, filters);
  const summary = summarize(filtered);
  const rows = sorted(filtered, sort);
  return <section className="grades-view" aria-label="成绩查询" aria-busy={!!busy}>
    <div className="grades-toolbar">
      <h2>成绩查询</h2>
      {data && <Badge variant={academic ? "warning" : "info"}>{source}{academic && data.partial ? " · 部分" : ""}</Badge>}
      <span role="status">
        {busy ? (busy === "plan" ? "正在读取培养方案明细…" : "正在读取成绩…")
          : data?.updatedAt && (data.fromCache ? "缓存于 " : "同步于 ") +
              new Date(data.updatedAt * 1000).toLocaleString("zh-CN", { hour12: false })}
      </span>
      <Button variant="outline" size="sm" disabled={!rows.length || !!busy} title="导出当前筛选结果"
        onClick={() => download(rows, summary.omitted, source)}><Download aria-hidden="true" />导出 CSV</Button>
      <Button variant="outline" size="sm" disabled={!!busy} onClick={() => load("refresh")}>
        <RefreshCw aria-hidden="true" />刷新成绩
      </Button>
    </div>
    {error && <div role="alert" className="grades-notice">{error}{all.length > 0 && " 当前显示上次读取的数据。"}</div>}
    {data?.warning && <div role="status" className="grades-notice">
      <span>{data.warning}{academic && (all.length ? "当前仅展示培养方案中已读取的课程。" : "暂无可用的培养方案成绩。")}</span>
      {academic && data.partial && <Button size="sm" variant="outline" disabled={!!busy || snap.academicLoading}
        onClick={() => load("plan")}>读取培养方案明细</Button>}
      {academic && <Button size="sm" variant="link" onClick={() => app.tree.switchTab("academic")}>查看学业情况</Button>}
    </div>}
    {all.length > 0 && <>
      <Filters rows={all} filters={filters} setFilters={setFilters} />
      <Summary rows={rows} total={all.length} summary={summary} academic={academic}
        serverGpa={snap.academicStatus?.summary?.serverGpa} />
      {rows.length ? <GradeTable rows={rows} omitted={summary.omitted} sort={sort} onSort={setSort} />
        : <div className="grades-empty">没有符合条件的成绩。<Button size="sm" variant="link" onClick={() => setFilters({})}>清空筛选</Button></div>}
    </>}
  </section>;
}
