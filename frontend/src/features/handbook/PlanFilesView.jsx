import { useEffect, useMemo, useState } from "react";
import { apiGet } from "../../api/client.js";
import { FileText, RefreshCw, ExternalLink, Lock, ChevronRight, GraduationCap, ChevronDown } from "lucide-react";
import { Button } from "../../components/ui/button";
import "./planfiles.css";

const KINDS = [
  { value: "", label: "全部" },
  { value: "undergraduate", label: "本科" },
  { value: "overseas", label: "港澳台/留学生" },
  { value: "notice", label: "通知办法" },
];

function Detail({ item, onClose }) {
  const [state, setState] = useState({ loading: true, data: null, error: "" });
  useEffect(() => {
    let active = true;
    setState({ loading: true, data: null, error: "" });
    apiGet("/api/plan-files/detail?id=" + encodeURIComponent(item.id))
      .then((data) => { if (active) setState({ loading: false, data, error: "" }); })
      .catch((err) => { if (active) setState({ loading: false, data: null, error: err?.message || "读取失败" }); });
    return () => { active = false; };
  }, [item.id]);
  const d = state.data;
  return (
    <div className="planfiles-detail" role="region" aria-label="文件详情">
      <div className="planfiles-detail-head">
        <strong>{item.title}</strong>
        <button type="button" className="planfiles-close" onClick={onClose} aria-label="收起">×</button>
      </div>
      <div className="planfiles-detail-meta">
        <span>{item.published}</span>
        {item.level && <span>{item.level} 级</span>}
        <a href={item.url} target="_blank" rel="noreferrer noopener"><ExternalLink size={13} /> 打开原文</a>
      </div>
      {state.loading && <p className="planfiles-hint">正在读取正文…</p>}
      {state.error && <p className="planfiles-warn" role="alert">{state.error}</p>}
      {d && d.restricted && (
        <p className="planfiles-warn" role="alert"><Lock size={14} /> {d.note}</p>
      )}
      {d && d.readable && (
        <div className="planfiles-text">{d.summary || "（正文为空，请点原文查看）"}</div>
      )}
      {d && !d.readable && !d.restricted && d.note && (
        <p className="planfiles-warn" role="alert">{d.note}</p>
      )}
    </div>
  );
}

function PlanNode({ node, depth }) {
  const [open, setOpen] = useState(depth < 1);
  const hasKids = (node.children || []).length > 0;
  const earned = node.earnedCredit ?? "-";
  const req = node.requiredCredit ?? "-";
  return (
    <li style={{ marginLeft: depth ? 14 : 0 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, padding: "3px 0" }}>
        {hasKids ? (
          <button type="button" onClick={() => setOpen(!open)} style={{ background: "none", border: 0, cursor: "pointer", padding: 0, color: "inherit" }}>
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
          </button>
        ) : <span style={{ width: 13, display: "inline-block" }} />}
        <span style={{ flex: 1, fontSize: 13 }}>{node.name}</span>
        <span style={{ fontSize: 12, color: node.passed ? "#0f7a43" : "#8a6d1f" }}>{earned} / {req} 学分</span>
      </div>
      {hasKids && open && <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>{node.children.map((c, i) => <PlanNode key={i} node={c} depth={depth + 1} />)}</ul>}
    </li>
  );
}

function MyPlan() {
  const [st, setSt] = useState({ loading: true, data: null, error: "" });
  useEffect(() => {
    let active = true;
    apiGet("/api/my-plan").then((d) => active && setSt({ loading: false, data: d, error: "" }))
      .catch((e) => active && setSt({ loading: false, data: null, error: e?.message || "读取失败（需先登录教务）" }));
    return () => { active = false; };
  }, []);
  const s = st.data?.summary || {};
  return (
    <div className="planfiles-detail" style={{ marginBottom: 12 }}>
      <div className="planfiles-detail-head"><strong><GraduationCap size={15} /> 我的培养方案（教务系统直接读取）</strong></div>
      {st.loading && <p className="planfiles-hint">正在从教务系统读取…</p>}
      {st.error && <p className="planfiles-warn" role="alert">{st.error}</p>}
      {st.data && (
        <>
          <div className="planfiles-detail-meta">
            <span>GPA {s.serverGpa || "-"}</span>
            <span>计划 {s.planTotalCourses || "-"} 门</span>
            <span>已通过 {s.planPassedCourses || "-"}</span>
            <span>在读 {s.planStudyingCourses || "-"}</span>
            <span>未修 {s.planUnstartedCourses || "-"}</span>
          </div>
          <ul style={{ listStyle: "none", margin: "8px 0 0", padding: 0 }}>
            {(st.data.nodes || []).map((n, i) => <PlanNode key={i} node={n} depth={0} />)}
          </ul>
        </>
      )}
    </div>
  );
}

export function PlanFilesView() {
  const [list, setList] = useState({ loading: true, items: [], warning: "", error: "", updatedAt: 0 });
  const [kind, setKind] = useState("");
  const [level, setLevel] = useState("");
  const [open, setOpen] = useState(null);

  async function load(refresh) {
    setList((prev) => ({ ...prev, loading: true, error: "" }));
    try {
      const data = await apiGet("/api/plan-files" + (refresh ? "?refresh=1" : ""));
      setList({ loading: false, items: data.items || [], warning: data.warning || "", error: "", updatedAt: data.updatedAt || 0 });
    } catch (err) {
      setList((prev) => ({ ...prev, loading: false, error: err?.message || "读取失败" }));
    }
  }
  useEffect(() => { load(false); }, []);

  const levels = useMemo(() => [...new Set(list.items.map((i) => i.level).filter(Boolean))].sort().reverse(), [list.items]);
  const items = list.items.filter((i) => (!kind || i.kind === kind) && (!level || i.level === level));

  return (
    <section className="planfiles-view" aria-label="教务文件与培养方案">
      <MyPlan />
      <div className="planfiles-toolbar">
        <div className="planfiles-group" role="group" aria-label="文件类型">
          {KINDS.map((k) => (
            <button key={k.value} type="button" aria-pressed={kind === k.value} onClick={() => setKind(k.value)}>{k.label}</button>
          ))}
        </div>
        <label className="planfiles-select">
          年级
          <select aria-label="年级" value={level} onChange={(e) => setLevel(e.target.value)}>
            <option value="">全部</option>
            {levels.map((l) => <option key={l} value={l}>{l} 级</option>)}
          </select>
        </label>
        <Button variant="outline" size="sm" loading={list.loading} onClick={() => load(true)}><RefreshCw size={14} /> 刷新</Button>
      </div>
      <p className="planfiles-summary">
        共 {items.length} 个文件{list.updatedAt ? ' · 同步于 ' + new Date(list.updatedAt * 1000).toLocaleString("zh-CN", { hour12: false }) : ""}
        <span className="planfiles-note">正文详情仅校内网络可读，校外可看列表并打开原文；登录后可在「学业情况」查看自己的学分进度。</span>
      </p>
      {list.warning && <p className="planfiles-warn" role="alert">{list.warning}</p>}
      {list.error && <p className="planfiles-warn" role="alert">{list.error}</p>}
      {list.loading && !list.items.length && <p className="planfiles-hint">正在读取教务文件列表…</p>}
      <ul className="planfiles-list">
        {items.map((item) => (
          <li key={item.id} className={open?.id === item.id ? "active" : ""}>
            <button type="button" className="planfiles-row" onClick={() => setOpen(open?.id === item.id ? null : item)}>
              <FileText size={15} aria-hidden="true" />
              <span className="planfiles-title">{item.title}</span>
              <span className="planfiles-tag">{item.level ? item.level + "级" : ""}</span>
              <span className="planfiles-tag">{KINDS.find((k) => k.value === item.kind)?.label || ""}</span>
              <span className="planfiles-date">{item.published}</span>
              <ChevronRight size={14} className="planfiles-caret" aria-hidden="true" />
            </button>
            {open?.id === item.id && <Detail item={item} onClose={() => setOpen(null)} />}
          </li>
        ))}
      </ul>
    </section>
  );
}
