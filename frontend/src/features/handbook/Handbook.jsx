import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { BookOpen, ChevronLeft, ChevronRight, Download, RefreshCw, Search, X, ZoomIn, ZoomOut } from "lucide-react";
import workerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import { exportHandbook, fetchHandbook, pageNumber, queryText, syncHandbooks } from "./handbook.js";
import "./handbook.css";

function semester(item) {
  return item.year + "–" + (Number(item.year) + 1) + " 学年 · 第" + (item.term === "1" ? "一" : "二") + "学期";
}

export function HandbookButton({ login = false }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={login ? "hb-launch hb-login" : "hb-launch"} aria-label="选课手册" onClick={() => setOpen(true)}>
      <BookOpen size={17} aria-hidden="true"/><strong><span>选课</span>手册</strong>
      {login && <><small>免登录查阅 · 自动同步</small><ChevronRight size={16}/></>}
    </button>
    {open && createPortal(<Library onClose={() => setOpen(false)} />, document.body)}
  </>;
}

function Library({onClose}) {
  const dialog = useRef(null);
  const [catalogue, setCatalogue] = useState(null);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const item = catalogue?.items.find(row => row.id === selected) ?? catalogue?.items[0];

  async function load(refresh) {
    setBusy(true);
    setError("");
    try {
      const data = await syncHandbooks(refresh);
      setCatalogue(data);
      if (refresh) {
        setSelected(data.latestId);
        setRevision(n => n + 1);
      }
    } catch (e) {
      setError(e.message || "暂时无法连接教务处，请稍后重试。");
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const el = dialog.current;
    el.showModal();
    load(false);
    return () => el.close();
  }, []);
  return <dialog ref={dialog} className="hb-dialog" aria-label="选课手册" onCancel={onClose}>
    <header>
      <div className="hb-heading"><BookOpen size={21}/><h2>选课手册</h2></div>
      <button type="button" disabled={busy} onClick={() => load(true)}><RefreshCw size={15}/>{busy ? "同步中" : "刷新目录"}</button>
      <button aria-label="关闭手册" onClick={onClose}><X size={19}/></button>
    </header>
    {error && <p className="hb-warning" role="alert">{error}</p>}
    {!item ? <div className="hb-center" role="status">{busy ? "正在查询浙江师范大学教务处…" : "暂无可用手册，请联网刷新目录。"}</div>
      : <>
        <section className="hb-meta">
          <select aria-label="选择手册学期" value={item.id} disabled={busy} onChange={e => setSelected(e.target.value)}>
            {catalogue.items.map(row => <option key={row.id} value={row.id}>{semester(row)}{row.id === catalogue.latestId ? "（最新）" : ""}</option>)}
          </select>
          <span>教务处 · {item.published} 发布</span>
          {catalogue.notice && <p className="hb-warning" role="status">{catalogue.notice}</p>}
        </section>
        <Reader key={item.id + "-" + revision} item={item}/>
      </>}
    <footer>手册自动同步。智能筛选的课号分类适用于 2026–2027 学年第二学期，其他学期请核对原文。</footer>
  </dialog>;
}

function Reader({item}) {
  const [blob, setBlob] = useState(null);
  const [doc, setDoc] = useState(null);
  const [problem, setProblem] = useState("");
  const [page, setPage] = useState(1);
  const [zoom, setZoom] = useState(100);
  const [reload, setReload] = useState(0);
  const total = doc?.numPages ?? 0;
  useEffect(() => {
    const controller = new AbortController();
    let task;
    const load = async () => {
      const data = await fetchHandbook(item.id, controller.signal);
      if (controller.signal.aborted) return;
      setBlob(data);
      const {getDocument, GlobalWorkerOptions} = await import("pdfjs-dist/legacy/build/pdf.mjs");
      const bytes = new Uint8Array(await data.arrayBuffer());
      if (controller.signal.aborted) return;
      GlobalWorkerOptions.workerSrc = workerUrl;
      task = getDocument({data: bytes, useWasm: false, useSystemFonts: true, isEvalSupported: false});
      const file = await task.promise;
      if (!controller.signal.aborted) setDoc(file);
    };
    load().catch(e => {
      if (!controller.signal.aborted) setProblem(task ? "预览失败，可保存 PDF 后用阅读器打开。" : e.message);
    });
    return () => { controller.abort(); task?.destroy().catch(() => {}); };
  }, [item.id, reload]);
  return <>
    <div className="hb-line">
      {doc ? <TextSearch doc={doc} jump={setPage}/> : <span role="status">{problem ? "载入失败" : blob ? "正在准备预览…" : "正在获取手册…"}</span>}
      <button type="button" className="hb-save" disabled={!blob} onClick={() => exportHandbook(item, blob)}><Download size={15}/>保存 PDF</button>
    </div>
    {problem ? <div className="hb-center" role="alert">{problem}<button onClick={() => {setProblem(""); setReload(n => n+1);}}>重新载入</button></div>
      : !doc ? <div className="hb-center">首次读取需要网络，获取后可离线查阅。</div>
      : <>
        <div className="hb-nav">
          <button aria-label="上一页" disabled={page === 1} onClick={() => setPage(page-1)}><ChevronLeft size={17}/></button>
          <input key={page} defaultValue={page} aria-label="跳转页码" inputMode="numeric" onFocus={e => e.target.select()}
            onKeyDown={e => { if (e.key === "Enter") e.target.blur(); }}
            onBlur={e => { const n = pageNumber(e.target.value, total) ?? page; e.target.value = n; setPage(n); }}/>
          <span>/ {total}</span>
          <button aria-label="下一页" disabled={page === total} onClick={() => setPage(page+1)}><ChevronRight size={17}/></button>
          <div className="hb-scale">
            <button aria-label="缩小" disabled={zoom <= 75} onClick={() => setZoom(zoom - (zoom > 150 ? 50 : 25))}><ZoomOut size={16}/></button>
            <button aria-label="恢复适宽" onClick={() => setZoom(100)}>{zoom}%</button>
            <button aria-label="放大" disabled={zoom >= 600} onClick={() => setZoom(zoom + (zoom >= 150 ? 50 : 25))}><ZoomIn size={16}/></button>
          </div>
        </div>
        <Sheet doc={doc} page={page} zoom={zoom}/>
        <div className="hb-foot">{blob && <span>已缓存 · {(blob.size/1048576).toFixed(1)} MB</span>}
          {item.id === "595981" && [[2,"目录"],[5,"选课须知"],[296,"体育"],[303,"通识"]].map(([n,title]) =>
            n <= total && <button key={n} onClick={() => setPage(n)}>{title}</button>)}
        </div>
      </>}
  </>;
}

function TextSearch({doc, jump}) {
  const cache = useRef(new Map());
  const run = useRef(0);
  const [query, setQuery] = useState("");
  const [progress, setProgress] = useState(0);
  const [matches, setMatches] = useState([]);
  const [status, setStatus] = useState("");
  useEffect(() => () => { ++run.current; }, [doc]);
  function stop() { ++run.current; setProgress(0); }
  async function search(e) {
    e.preventDefault();
    if (progress) {stop(); setStatus("已停止"); return;}
    const key = queryText(query);
    if (!key) return;
    const id = ++run.current;
    setStatus("");
    setMatches([]);
    const hits = [];
    let skipped = 0;
    for (let n=1; n<=doc.numPages; n++) {
      if (run.current !== id) return;
      if (!cache.current.has(n)) {
        try {
          const pdfPage = await doc.getPage(n);
          const text = await pdfPage.getTextContent();
          if (run.current !== id) return;
          cache.current.set(n, queryText(text.items.map(i => i.str ?? "").join("")));
        } catch { if (run.current !== id) return; skipped++; }
      }
      if (cache.current.get(n)?.includes(key)) {
        hits.push(n);
        if (hits.length === 1) jump(n);
        setMatches([...hits]);
      }
      if (n === 1 || n % 5 === 0) setProgress(n);
    }
    setProgress(0);
    setStatus((hits.length ? hits.length + " 页匹配" : "未找到匹配文字") + (skipped ? "，跳过 " + skipped + " 页" : ""));
  }
  return <form className="hb-search" onSubmit={search}>
    <input type="search" value={query} maxLength={100} aria-label="搜索手册" placeholder="搜索课程、课号或教师" onChange={e => {
      stop(); setMatches([]); setStatus(""); setQuery(e.target.value);
    }}/>
    <button type="submit" disabled={!queryText(query)}>{progress ? "停止" : <><Search size={15}/>搜索</>}</button>
    {(status || !!progress || !!matches.length) && <div className="hb-results">
      <span role="status">{progress ? progress + "/" + doc.numPages + " 页" : status}</span>
      {matches.map(n => <button type="button" key={n} onClick={() => jump(n)}>第 {n} 页</button>)}
    </div>}
  </form>;
}

function Sheet({doc, page, zoom}) {
  const holder = useRef(null);
  const [width,setWidth] = useState(0);
  const [error,setError] = useState("");
  useEffect(() => {
    const el = holder.current;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {holder.current.scrollTo(0,0);}, [page]);
  useEffect(() => {
    if (!width) return;
    const canvas = document.createElement("canvas");
    canvas.setAttribute("aria-label", "手册第 " + page + " 页");
    canvas.setAttribute("role", "img");
    const target = holder.current;
    let alive = true;
    let rendering;
    setError("");
    async function paint() {
      const sheet = await doc.getPage(page);
      if (!alive) return;
      const base = sheet.getViewport({scale:1});
      const logical = Math.min(width - 16, 1024) * zoom / 100;
      const scale = Math.min(logical * Math.min(devicePixelRatio || 1, 3) / base.width,
        Math.sqrt(5000000 / (base.width * base.height)));
      const viewport = sheet.getViewport({scale});
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      canvas.style.width = logical + "px";
      rendering = sheet.render({canvasContext:canvas.getContext("2d"), viewport});
      await rendering.promise;
      if (alive) target.replaceChildren(canvas);
    }
    paint().catch(() => { if (alive) setError("这一页无法预览，可保存 PDF 查看。"); });
    return () => { alive = false; rendering?.cancel(); canvas.remove(); };
  }, [width, page, doc, zoom]);
  return <div className="hb-paper" ref={holder} tabIndex={0} aria-label="选课手册预览">{error || null}</div>;
}
