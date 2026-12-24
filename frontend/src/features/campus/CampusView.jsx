import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft, ArrowUpRight, Bookmark, CalendarDays, Check, ChevronRight, CircleAlert,
  Calculator, CalendarRange, Award, UsersRound,
  Copy, FileText, LibraryBig, Map as MapIcon, Newspaper, Paperclip, RefreshCw, Search, X,
} from "lucide-react";
import { bookmarks, getCampus, lastCheck, publicLink, results } from "./campus.js";
import "./campus.css";
import { BonusTool } from "./BonusTool.jsx";
import "./growth.css";

const initialFilters = {mode: "item", category: "", source: "", query: ""};
const modes = [
  ["item", "找事项", LibraryBig], ["file", "找文件", Paperclip], ["news", "通知", Newspaper],
  ["event", "看日程", CalendarDays], ["saved", "收藏", Bookmark],
];

function useBookmarks(item) {
  const [saved, setSaved] = useState({});
  const [warning, setWarning] = useState("");
  const confirmed = useRef({});
  const sequence = useRef(0);
  const viewed = useRef("");
  function write(change) {
    const version = ++sequence.current;
    setWarning("");
    if (change) setSaved(old => {
      const next = {...old};
      if (change.revision) next[change.id] = change.revision;
      else delete next[change.id];
      return next;
    });
    bookmarks(change).then(next => {
      confirmed.current = next;
      if (sequence.current === version) setSaved(next);
    }).catch(() => {
      if (sequence.current === version) setSaved(confirmed.current);
      setWarning(change ? "未能确认本次收藏变更，请重新读取。" : "未能读取本机收藏，请重试。");
    });
  }
  useEffect(() => { write(); }, []);
  useEffect(() => {
    const key = item ? item.id + ":" + item.revision : "";
    if (!key) viewed.current = "";
    if (item && viewed.current !== key && Object.hasOwn(saved, item.id) && saved[item.id] < item.revision) {
      viewed.current = key;
      write({id:item.id, revision:item.revision});
    }
  }, [item, saved]);
  return {saved, warning, retry:() => write(), toggle:doc =>
    write({id:doc.id, revision:Object.hasOwn(saved, doc.id) ? 0 : doc.revision})};
}

function useCatalogue() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(true);
  const [request, setRequest] = useState(0);
  useEffect(() => {
    let timer, controller, closed = false;
    async function reload(force) {
      controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 15000);
      let delay = 60000;
      try {
        const next = await getCampus(force, controller.signal);
        if (closed) return;
        setData(next);
        setError("");
        if (next.refreshing) delay = 3000;
      } catch (err) {
        if (!closed) setError(controller.signal.aborted ? "本机响应超时，请稍后再试。"
          : err instanceof TypeError ? "无法连接本机助手，请确认服务已启动。" : err.message);
      } finally {
        clearTimeout(timeout);
        if (!closed) {
          setWaiting(false);
          timer = setTimeout(() => reload(false), delay);
        }
      }
    }
    setWaiting(true);
    reload(request > 0);
    return () => { closed = true; clearTimeout(timer); controller.abort(); };
  }, [request]);
  return {data, error, busy: waiting || (!error && data?.refreshing), refresh: () => setRequest(n => n + 1)};
}

function Link({url, children, className}) {
  const href = publicLink(url);
  // The Android shell hands a same-window tap to the system browser.
  const androidShell = typeof window !== "undefined" && window.ZjnuWatch && /Android/i.test(navigator.userAgent);
  return href ? <a href={href} target={androidShell ? "_self" : "_blank"} rel="noopener noreferrer" className={className}>
    {children}<ArrowUpRight size={15} aria-hidden="true"/>
  </a> : <span>{children}</span>;
}

function Skyline() {
  return <svg viewBox="0 0 330 180" preserveAspectRatio="xMaxYMax meet" className="cp-sky" aria-hidden="true" fill="none">
    <circle cx="222" cy="79" r="63" fill="#d7f0aa" opacity=".86"/>
    <g stroke="#c7efdc" strokeWidth="1.8" strokeLinecap="round">
      <path d="M100 43q6-1 10 5 2-7 10-9M123 32q7-2 10 4 3-7 11-7M259 49q8-1 11 5 4-8 14-9"/>
    </g>
    <path fill="#28716c" d="M0 180V129Q65 71 154 98T330 69V180"/>
    <path fill="#14555a" d="M0 180V137Q75 109 170 112T330 86V180"/>
    <g stroke="#91c6ab" strokeLinejoin="round" strokeWidth="1.1">
      <path d="M51 174v-61h275v61m-275-57h275" fill="#155458"/>
      {Array.from({length:15},(_,i)=><path key={i} d="M0 0h9v15H0zM0 23h9v15H0z" transform={'translate('+(61+i*17)+' 125)'} fill="#0a3b43"/>)}
      <path fill="#17494c" d="M130 174V95h119v79zM145 95V83h89v12m-82-12V73h75v10"/>
      <path d="M125 95h129m-129 5h129M145 88h89m-67-10h44M135 158h15m79 0h15"/>
      {[143,189,235].map(x=><path key={x} transform={'translate('+x+' 0)'} d="M-6 146v-34h12v34z" fill="#0d2e36"/>)}
      <path d="M161 174v-37a28 28 0 0 1 56 0v37" fill="#0a3038"/>
      <path d="M168 174v-36a21 21 0 0 1 42 0v36m-39-7h36m-38 4h40"/>
    </g>
    {[37,78,295,314].map((x,i)=><g key={x} transform={'translate('+x+' 176) scale('+(i%2 ? .80 : 1)+')'}>
      <ellipse cy="-50" rx="15" ry="41" fill="#77ab7c"/>
      <path d="M0 0V-74M0-48l10-10M0-39l-8-13" stroke="#20574d" strokeWidth="1.5"/>
    </g>)}
    <path d="M0 175h330v5H0z" fill="#0b3441"/>
  </svg>;
}

function Hero({filters, change, preset}) {
  const field = useRef(null);
  return <section className="cp-hero">
    <Skyline/>
    <h2>今天要办什么事？</h2>
    <form role="search" onSubmit={e => { e.preventDefault(); field.current.blur(); document.getElementById("cp-list")?.focus(); }}>
      <Search aria-hidden="true" size={20}/>
      <input ref={field} aria-label="搜索事项、文件和日程" value={filters.query} maxLength={100} placeholder="搜事项、文件名，或直接提问"
        onChange={e => change({query:e.target.value})}
        onKeyDown={e => {
          if (e.key === "Escape" && filters.query) { e.preventDefault(); e.stopPropagation(); change({query:""}); }
        }}/>
      {filters.query && <button type="button" aria-label="清空搜索" onClick={() => {change({query:""}); field.current.focus();}}><X size={17}/></button>}
      <button className="cp-primary" type="submit">查找</button>
    </form>
    <div className="cp-chips">{["开题报告模板", "双创退课", "校园卡激活", "在读证明"].map(query =>
      <button key={query} type="button" onClick={()=>preset({query})}>{query}</button>)}</div>
  </section>;
}

function Filters({items, filters, change, count, reset}) {
  const categories = [...new Set(items.map(item => item.cat).filter(Boolean))];
  const sources = [...new Set(items.map(item => item.source).filter(Boolean))];
  return <>
    <div className="cp-tabs" role="group" aria-label="查询视图">
      {modes.map(([key, label, Icon]) => <button key={key} type="button" aria-pressed={filters.mode === key}
        onClick={()=>change({mode:key})}><Icon size={16} aria-hidden="true"/>{label}</button>)}
    </div>
    <div className="cp-filters">
      <select aria-label="筛选主题" value={filters.category} onChange={e => change({category:e.target.value})}>
        <option value="">全部主题</option>
        {categories.map(cat => <option key={cat}>{cat}</option>)}
      </select>
      <select aria-label="筛选来源" value={filters.source} onChange={e => change({source:e.target.value})}>
        <option value="">全部来源</option>
        {sources.map(name => <option key={name}>{name}</option>)}
      </select>
      <span role="status" aria-live="polite">{count} {filters.mode === "file" ? "份" : "条"}</span>
      {(filters.category || filters.source || filters.query) && <button type="button" onClick={reset}>重置</button>}
    </div>
  </>;
}

function Save({item, saved, toggle, full}) {
  const active = Object.hasOwn(saved, item.id);
  const label = active ? "取消收藏" : "收藏事项";
  return <button className="cp-save" type="button" aria-label={label+" "+item.title} title={label}
    aria-pressed={active} onClick={() => toggle(item)}>
    <Bookmark size={17} fill={active ? "currentColor" : "none"} aria-hidden="true"/>{full && label}
  </button>;
}

function Result({row, today, select, saved, toggle}) {
  const {item, file, event} = row;
  const past = event && event.end < today;
  const label = row.news ? item.titleOfSource : file?.name || event?.title || item.title;
  const updated = Object.hasOwn(saved, item.id) && saved[item.id] < item.revision;
  return <li className="cp-row">
    <button type="button" className="cp-result" onClick={() => select(item.id)}>
      {file ? <span className="cp-ext">{file.type || "附件"}</span>
        : event ? <span className="cp-cal"><small>{event.start.slice(0,4)}</small>{event.start.slice(5).replace("-", "/")}</span>
        : <span className="cp-symbol"><FileText size={19} aria-hidden="true"/></span>}
      <span className="cp-info">
        <strong>{label}{updated && <em>有更新</em>}</strong>
        <span className="cp-description">{file ? [file.note, item.title].filter(Boolean).join(" · ")
          : event ? [event.label, event.note].filter(Boolean).join(" · ") : item.summary}</span>
        <small>{[item.source, (row.news || !item.curated) && item.date, item.who].filter(Boolean).join(" · ")}
          {past && <em>已过期</em>}
          {item.restricted && <em>访问受限</em>}
          {!event && !item.restricted && item.tag && <em>{item.tag}</em>}
        </small>
      </span>
    </button>
    {file && publicLink(file.url) ? <Link className="cp-get" url={file.url}>取文件</Link> : <Save {...{item, saved, toggle}}/>}
  </li>;
}

function Sources({sources}) {
  return <section className="cp-box cp-sources">
    <h3>官方来源</h3>
    {sources.map(source => <div key={source.key}>
      <Link url={source.url}>{source.name}</Link>
      <small>{source.checked ? "最近成功 "+lastCheck(source.checked) : "尚未同步成功"}</small>
      {source.error && <p>{source.error}</p>}
    </div>)}
    <small>时间均为北京时间。仅整理公开信息，办理前请核对原文。</small>
  </section>;
}

function Agenda({items, today, select, showAll}) {
  const upcoming = results(items, {...initialFilters, mode:"event"}, {}, today)
    .filter(row => row.event.end >= today).slice(0, 3);
  return <section className="cp-box cp-agenda">
    <h3><CalendarDays size={17} aria-hidden="true"/>近期日程<button type="button" onClick={showAll}>全部<ChevronRight size={14}/></button></h3>
    {!upcoming.length && <small>暂时没有已核实的近期日程</small>}
    {upcoming.map(({item,event}, i) => <button key={i} type="button" onClick={() => select(item.id)}>
      <time dateTime={event.start}>{event.label}</time>
      <strong>{event.title}</strong>
      <small>{item.source} · {event.note}</small>
    </button>)}
  </section>;
}

const growthTabs = [
  ["credit","加分试算","竞赛、专利、软著", Calculator],
  ["activity","活动年历","近期与往年时间", CalendarRange],
  ["review","综测评优","材料与计分依据", Award],
  ["league","团学安排","入团、入党时间", UsersRound],
];

function Growth({items, today, group, setGroup, select}) {
  const [period, setPeriod] = useState("all");
  const [topic, setTopic] = useState("");
  const candidates = items.filter(i => i.group === group);
  const dated = d => d.events.some(e => e.end >= today);
  const forecast = d => !!d.watch && d.until >= today;
  const tabs = [["all","全部"],["now","近期已公布"],["watch","时间预测"],["past","历年记录"]];
  function firstDay(d) { return d.events.find(e=>e.end>=today)?.start || "9999"; }
  const visible = candidates.filter(i=>group!=="activity" || period==="all" ||
    (period==="now" && dated(i)) || (period==="watch" && forecast(i)) || (period==="past" && i.history?.length));
  const shown = topic && group==="activity"
    ? results(visible, {...initialFilters,query:topic}, {}, today).map(r=>r.item) : visible;
  if (group==="activity" && !topic) shown.sort((a,b) => firstDay(a).localeCompare(firstDay(b))
    || Number(forecast(b)) - Number(forecast(a)) || (a.until||"9999").localeCompare(b.until||"9999") || b.date.localeCompare(a.date));
  return <>
    <nav className="cg-launch" aria-label="成长与加分">
      {growthTabs.map(([k,title,note,Icon])=><button key={k} type="button" aria-pressed={group===k}
          onClick={()=>{setGroup(group===k?"":k);setPeriod("all");setTopic("")}}>
        <Icon size={20} aria-hidden="true"/><span><strong>{title}</strong><small>{note}</small></span>
        <ChevronRight size={15}/>
      </button>)}
    </nav>
    {group && <section className="cg-panel" aria-label="成长专题">
      <div className="cg-title">
        <button type="button" onClick={()=>setGroup("")}><ArrowLeft size={16}/>全部事项</button>
        <h2>{growthTabs.find(r=>r[0]===group)[1]}</h2>
      </div>
      {group==="credit" && <>
        <BonusTool/>
        <div className="cg-links">
          <Link url={items.find(i=>i.id==="award")?.url}>校级奖励办法</Link>
          <Link url={items.find(i=>i.id==="gpa")?.url}>绩点换算依据</Link>
          <button type="button" onClick={()=>select("levels")}>历年赛项分级 <ChevronRight size={15}/></button>
        </div></>}
      {group==="activity" && <>
        <div className="cg-ranges">
          {tabs.map(([k,title])=><button type="button" key={k} aria-pressed={k===period} onClick={()=>setPeriod(k)}>{title}</button>)}
          <input type="search" value={topic} onChange={e=>setTopic(e.target.value)} aria-label="筛选活动" placeholder="例如 光赛、电赛、大创" maxLength={60}/>
        </div>
        <p className="cg-caption">按公开通知整理。预测只提示何时留意新通知，不计入正式日程。点击卡片可查样本年份和原文。</p>
      </>}
      {group==="review" && <p className="cg-caption">物电学院本年度分值尚待核对。历史分、创新创业学分和课程成绩分别展示。</p>}
      {group==="league" && <p className="cg-caption">公开信息仅能确认部分流程节点。首次收件请问所在支部，培训和公示日期不能当作申请截止日。</p>}
      <div className="cg-cards">
        {shown.map(d=><button type="button" className="cg-card" key={d.id} onClick={()=>select(d.id)}>
          <small>{d.source} · {d.tag}{d.date && " · "+d.date}</small>
          <strong>{d.title}<ChevronRight size={16}/></strong>
          <span>{d.summary}</span>
          {dated(d) && <b>{d.events.filter(e=>e.end>=today).map(e=>e.start.slice(0,4)+" 年 "+e.label+" · "+e.note).join(" / ")}</b>}
          {!!d.history?.length && <small className="cg-history-label">{d.history.length} 条历史记录　{d.history.map(h=>h.day).join(" · ")}</small>}
          {forecast(d) && <em>{group==="league" ? "咨询建议" : "关注建议"}　{d.watch}</em>}
        </button>)}
        {!shown.length && <p className="cp-blank">该范围暂时没有匹配项。</p>}
      </div>
    </section>}
  </>;
}

function Evidence({item,today}) {
  return <>
    {!!item.history?.length && <section>
      <h3>历年节点 <small>点击日期核对来源</small></h3>
      {item.history.map(h=><div key={h.day+h.label} className="cp-date">
        <Link url={h.url}>{h.day}</Link><span>{h.label}</span>
      </div>)}
      {item.watch && item.until >= today && <p className="cp-note">
        {item.group==="league" ? "提前咨询建议" : "经验预测"} · {item.watch} 此项不作为报名起止时间。
      </p>}
    </section>}
    {!!item.links?.length && <section><h3>相关依据</h3><div className="cg-links">
      {item.links.map(l=><Link key={l.url} url={l.url}>{l.name}</Link>)}
    </div></section>}
  </>;
}

function Detail({item, saved, toggle, today, estimate}) {
  const [copy, setCopy] = useState("");
  async function share() {
    try {
      await navigator.clipboard.writeText(item.title + "\n" + publicLink(item.url));
      setCopy("已复制标题和原文链接");
    } catch { setCopy("当前环境无法复制，请打开原文后分享。"); }
  }
  return <article className="cp-detail cp-box">
    <div className="cp-tools">
      <span>{item.cat}</span>
      <Save item={item} saved={saved} toggle={toggle} full/>
      {publicLink(item.url) && <button type="button" onClick={share}>{copy.startsWith("已") ? <Check size={16}/> : <Copy size={16}/>}复制原文链接</button>}
    </div>
    {copy && <p role="status">{copy}</p>}
    <h2>{item.title}</h2>
    <p className="cp-who">{[item.who, item.tag].filter(Boolean).join(" · ")}</p>
    <p className="cp-lead">{item.summary}</p>
    {item.group === "credit" && <button type="button" className="cg-start" onClick={estimate}>
      <Calculator size={16}/>试算课程加分和绩点变化
    </button>}
    {item.changed.length > 0 && <p className="cp-note">本次更新 · {item.changed.join("、")}</p>}
    {item.events.length > 0 && <section>
      <h3>相关时间 <small>北京时间</small></h3>
      {item.events.map((event,i) => <div key={i} className="cp-date">
        <time dateTime={event.start}>{event.start.slice(0,4)} 年 {event.label}</time>
        <div><strong>{event.title}</strong> {event.end < today && <em>已过期</em>}<p>{event.note}</p></div>
      </div>)}
    </section>}
    {item.steps.length > 0 && <section>
      <h3>办理说明</h3>
      <ol>{item.steps.map((line,i) => <li key={i}>{line}</li>)}</ol>
    </section>}
    {item.files.length > 0 && !item.restricted && <section>
      <h3>文件与表格</h3>
      {item.files.map((file,i) => <div key={i} className="cp-attachment">
        <span className="cp-ext">{file.type || "附件"}</span>
        <div><strong>{file.name}</strong><p>{file.note}</p></div>
        {publicLink(file.url) ? <Link url={file.url}>取文件</Link> : <Link url={item.url}>原文查找</Link>}
      </div>)}
    </section>}
    <Evidence {...{item,today}}/>
    <section className="cp-cite">
      <h3>来源与依据</h3>
      <Link url={item.url}>{item.titleOfSource || "打开学校原文"}</Link>
      <p>{[item.source, item.date, item.where].filter(Boolean).join(" · ")}</p>
      {item.restricted && <p className="cp-note">请在校方允许的访问环境中阅读。</p>}
      <p>{item.curated ? "人工整理" : "官网自动收录"}{item.revision > 1 && " · 第 " + item.revision + " 版"} · 办理前请核对学校原文</p>
    </section>
  </article>;
}

export function CampusView({onClose, initialId = "", onSelect}) {
  const dialog = useRef(null);
  const body = useRef(null);
  const previous = useRef(null);
  const {data, error, busy, refresh} = useCatalogue();
  const [filters, setFilters] = useState(initialFilters);
  const [group, setGroup] = useState("");
  const [limit, setLimit] = useState(30);
  const item = data?.items.find(row => row.id === initialId);
  const {saved, toggle, warning:storageWarning, retry} = useBookmarks(item);
  const rows = useMemo(() => data ? results(data.items, filters, saved, data.today) : [], [data, filters, saved]);

  useLayoutEffect(() => {
    const el = dialog.current;
    el.showModal();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    const restore = previous.current;
    if (!initialId && restore) {
      body.current.scrollTop = restore.top;
      if (restore.focus?.isConnected) restore.focus.focus({preventScroll:true});
      previous.current = null;
    } else {
      body.current.scrollTop = 0;
      body.current.focus({preventScroll:true});
    }
  }, [initialId]);

  function select(id) {
    previous.current = {top: body.current.scrollTop, focus: document.activeElement};
    onSelect(id);
  }
  function change(partial) {
    setFilters(old => ({...old, ...partial}));
    setLimit(30);
  }
  function preset(values) {
    change({...initialFilters, ...values});
    body.current.scrollTop = 0;
  }
  const reset = () => preset({mode:filters.mode});
  const warning = error || data?.warning || (data?.sources.some(s => s.error) ? "部分来源未能同步，详情见官方来源。" : "");
  return <dialog className="cp-dialog" ref={dialog} aria-labelledby="cp-title"
    onCancel={e => {e.preventDefault(); initialId ? onSelect("") : group ? setGroup("") : onClose();}}
    onClick={e => {if (e.target === dialog.current) onClose();}}>
    <header className="cp-bar">
      {initialId ? <button type="button" onClick={() => onSelect("")} aria-label="返回办事通列表"><ArrowLeft size={19}/>返回</button>
        : <span className="cp-logo"><MapIcon size={19}/></span>}
      <h1 id="cp-title">浙师办事通</h1>
      <button type="button" onClick={refresh} disabled={busy} aria-label="刷新官方来源">
        <RefreshCw size={15} className={busy ? "cp-spin" : ""}/>{busy ? "同步中" : "刷新"}
      </button>
      <button type="button" aria-label="关闭办事通" onClick={onClose}><X size={20}/></button>
    </header>
    <div className="cp-scroll" ref={body} tabIndex={-1} role="region" aria-label={initialId ? "事项详情" : "办事通首页"}>
      {warning && <div className="cp-alert" role="status">
        <CircleAlert size={16}/><span>{warning}{error && data && " 正在显示上次读取的内容。"}</span>
        {error && <button type="button" disabled={busy} onClick={refresh}>重试</button>}
      </div>}
      {storageWarning && <div className="cp-alert" role="status"><span>{storageWarning}</span>
        <button type="button" onClick={retry}>重新读取</button></div>}
      {!data ? <div className="cp-blank" role="status">{error ? "暂时无法显示办事通" : "正在读取校园信息…"}</div> :
        <>
          <div hidden={!!initialId}>
            {!group && <Hero {...{filters, change, preset}}/>}
            <Growth {...{items:data.items, today:data.today, group, select,
              setGroup:next=>{setGroup(next); body.current.scrollTop=0;}}}/>
            {!group && <div className="cp-grid">
              <section id="cp-list" tabIndex={-1} className="cp-box cp-list" aria-label="查询结果">
                <Filters {...{items:data.items, filters, change, count:rows.length, reset}}/>
                {filters.mode === "news" && <p className="cp-helper">按官网发布日期排列，同一篇原文只显示一次。已收录的通知并非全校完整清单。</p>}
                {filters.mode === "saved" && <p className="cp-helper">收藏保存在当前设备。事项修订后会在这里标出更新。</p>}
                {filters.mode === "event" && <p className="cp-helper">只列出日期明确的事项，均为北京时间。请核对适用对象。</p>}
                {rows.length ? <>
                  <ul>{rows.slice(0,limit).map((row,i) => <Result key={row.item.id+"-"+i}
                    {...{row, today:data.today, select, saved, toggle}}/>)}</ul>
                  {rows.length > limit && <button type="button" className="cp-more" onClick={() => setLimit(n => n+30)}>更多结果 · 还有 {rows.length-limit} 条</button>}
                </> : <div className="cp-blank">
                  <Search size={26}/>
                  {filters.mode === "saved" && !Object.keys(saved).length ? "点事项旁的书签即可收藏。" :
                    <>没有匹配的{modes.find(m => m[0] === filters.mode)?.[1].replace(/^[找看]/,"")}。
                      <small>可缩短关键词或查看学校原文，不会自动替换你指定的年级、届别或学期。</small></>}
                  <button type="button" onClick={() => preset({})}>查看全部事项</button>
                </div>}
              </section>
              <aside>
                <Agenda {...{items:data.items, today:data.today, select, showAll:()=>preset({mode:"event"})}}/>
                <Sources sources={data.sources}/>
                {data.asOf && <p>内置指南整理于 {data.asOf}</p>}
              </aside>
            </div>}
          </div>
          {initialId && (item ? <Detail key={item.id} {...{item, saved, toggle, today:data.today}}
            estimate={()=>{previous.current=null; setGroup("credit"); onSelect("");}}/> :
            <div className="cp-blank" role="status">
              当前目录未收录这条信息，可能已撤下或尚未同步。
              <button type="button" onClick={() => onSelect("")}>返回列表</button>
            </div>)}
        </>}
    </div>
  </dialog>;
}
