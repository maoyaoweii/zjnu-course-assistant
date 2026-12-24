import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Map, ChevronRight } from "lucide-react";
import { CampusView } from "../features/campus/CampusView.jsx";

// Same-document navigation keeps the student's work, session, and active tasks mounted.
function campusId() {
  const match = /^#campus(?:\/([a-zA-Z0-9_-]{1,80}))?$/.exec(location.hash);
  return match ? (match[1] || "") : null;
}

export function CampusButton({ login = false }) {
  return <button type="button" aria-label="浙师办事通" aria-haspopup="dialog"
    className={"hb-launch campus-entry" + (login ? " hb-login" : "")}
    onClick={() => { location.hash = "campus"; }}>
    <Map size={17} aria-hidden="true" /><strong><span>浙师</span>办事通</strong>
    {login && <><small>免登录查通知、找表格</small><ChevronRight size={16} /></>}
  </button>;
}

export function CampusRoute() {
  const [id, setId] = useState(campusId);
  useEffect(() => {
    const route = () => setId(campusId());
    window.addEventListener("hashchange", route);
    return () => window.removeEventListener("hashchange", route);
  }, []);
  const select = useCallback(next => {
    const hash = next === null ? "" : "#campus" + (next ? "/" + encodeURIComponent(next) : "");
    history.replaceState(history.state, "", location.pathname + location.search + hash);
    setId(next);
  }, []);
  const close = useCallback(() => select(null), [select]);
  // Public sources use an independent cache. Do not start any school account request.
  useEffect(() => {
    const check = () => {
      if (!document.hidden && campusId() == null)
        fetch("/api/campus/status", {cache:"no-store"}).catch(() => {});
    };
    const initial = setTimeout(check, 30000);
    const timer = setInterval(check, 15 * 60000);
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(initial);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
  return id === null ? null : createPortal(
    <CampusView onClose={close} initialId={id} onSelect={select} />, document.body
  );
}
