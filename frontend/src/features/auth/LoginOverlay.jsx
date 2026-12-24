import { HandbookButton } from "../handbook/Handbook.jsx";
import { CampusButton } from "../../shell/CampusRoute.jsx";
import { useEffect, useState } from "react";
import { PublicServices } from "../../shell/PublicServices.jsx";
import { useSnapshot } from "valtio";
import { ArrowRight, Eye, EyeOff, LoaderCircle, LockKeyhole, Monitor, UserRound, ShieldCheck, X } from "lucide-react";
import { useAppContext } from "../../app/app-context.jsx";
import { state } from "../../app/state.js";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Tabs, TabsList, TabsPanel, TabsTab } from "../../components/ui/tabs";
import { LOGIN_URL } from "./auth.js";

import { CampusMark } from "../../shell/CampusMark.jsx";
import campusArt from "../../assets/campus-books.png";
import "./login.css";

function CampusScene() {
  // Only the decorative layers move. Form controls stay on a fixed plane.
  function shift(event) {
    if (event.pointerType !== "mouse" || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const el = event.currentTarget;
    const rect = el.getBoundingClientRect();
    el.style.setProperty("--drift-x", ((event.clientX - rect.left) / rect.width - .5) * 14 + "px");
    el.style.setProperty("--drift-y", ((event.clientY - rect.top) / rect.height - .5) * 10 + "px");
  }
  function rest(event) {
    event.currentTarget.style.removeProperty("--drift-x");
    event.currentTarget.style.removeProperty("--drift-y");
  }
  return <div className="campus-scene" aria-hidden="true" onPointerMove={shift} onPointerLeave={rest}>
    <div className="campus-orbit" />
    <div className="campus-sky">
      <i/><i/><i/><i/><i/><i/><i/><i/>
    </div>
    <img className="campus-model" src={campusArt} alt="" draggable="false" fetchPriority="high" />
  </div>;
}

function LoginForm({ switching }) {
  const app = useAppContext();
  const { busy, loginStatus } = useSnapshot(state.auth);
  const [method, setMethod] = useState("password");
  const [reveal, setReveal] = useState(false);
  const cookie = method === "cookie";

  function submit(event) {
    event.preventDefault();
    if (state.auth.busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    // 敏感信息仅用于这一次提交，不写入全局状态或本地存储。
    form.elements.namedItem(cookie ? "cookies" : "password").value = "";
    setReveal(false);
    app.auth.login(method, fields).then(() => {
      if (!state.auth.loginStatus) form.reset();
    }).catch(app.showError);
  }

  return (
    <section aria-labelledby="login-title" className="login-panel">
      <div className="login-welcome">
        <h1 id="login-title">{switching ? "切换账号" : "欢迎登录"}</h1>
        {switching && <Button variant="ghost" size="icon" disabled={busy} aria-label="取消切换账号" onClick={() => app.auth.switchAccount(false)}><X /></Button>}
      </div>
      <p className="login-description">
        {switching ? "提交后将退出当前账号，登录新账号。" : "使用浙江师范大学教务系统账号登录"}
      </p>
      <form autoComplete="off" onSubmit={submit} aria-busy={busy}>
        <Tabs value={method} onValueChange={(value) => {
          if (busy) return;
          state.auth.loginStatus = "";
          setReveal(false);
          setMethod(value);
        }}>
          <TabsList aria-label="登录方式" className="login-method">
            <TabsTab className="flex-1" value="password" disabled={busy}>学号密码</TabsTab>
            <TabsTab className="flex-1" value="cookie" disabled={busy}>Cookie 登录</TabsTab>
          </TabsList>
          <TabsPanel value="password" className="login-fields">
            <div>
              <Label htmlFor="student-number">学号</Label>
              <div className="login-field">
                <UserRound aria-hidden="true" />
                <Input nativeInput size="lg" id="student-number" name="studentNumber" placeholder="请输入学号" enterKeyHint="next" autoCorrect="off" autoCapitalize="none" autoComplete="off" spellCheck={false} disabled={busy || cookie} required />
              </div>
            </div>
            <div>
              <Label htmlFor="password">密码</Label>
              <div className="login-field">
                <LockKeyhole aria-hidden="true" />
                <Input nativeInput size="lg" id="password" name="password" type={reveal ? "text" : "password"} placeholder="请输入教务系统密码" enterKeyHint="go" autoComplete="off" spellCheck={false} autoCorrect="off" autoCapitalize="none" disabled={busy || cookie} required />
                <button type="button" className="login-reveal" disabled={busy} aria-label={reveal ? "隐藏密码" : "显示密码"} onClick={() => setReveal(v => !v)}>
                  {reveal ? <EyeOff/> : <Eye/>}
                </button>
              </div>
            </div>
          </TabsPanel>
          <TabsPanel value="cookie">
            <Label htmlFor="cookie-input">教务系统 Cookie</Label>
            <textarea
              id="cookie-input"
              name="cookies"
              className="mt-2 block min-h-24 w-full resize-y rounded-lg border border-white/10 bg-white/5 p-3 text-sm placeholder:text-slate-500 focus-visible:outline-2 focus-visible:outline-sky-400"
              placeholder="粘贴当前登录会话的 Cookie"
              aria-describedby="cookie-tip"
              autoCapitalize="none"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              disabled={busy || !cookie}
              required
            />
            <p id="cookie-tip" className="mt-2 text-xs leading-5 text-slate-400">仅使用本人账号的 Cookie，请勿分享给他人。</p>
          </TabsPanel>
        </Tabs>
        {loginStatus && <p id="login-status" role="alert" className="mt-4 break-words text-sm leading-5 text-rose-300">{loginStatus}</p>}
        <Button
          id={cookie ? "cookie-login-button" : "login-button"}
          type="submit"
          size="xl"
          disabled={busy}
          className="login-submit"
        >
          {busy ? <><LoaderCircle className="animate-spin" />正在登录…</> : <>{switching ? "切换账号" : "登录"}<ArrowRight /></>}
        </Button>
      </form>
      <div className="login-privacy">
        <a href={LOGIN_URL+"/jwglxt/xtgl/login_slogin.html"} target="_blank" rel="noreferrer noopener" title="打开学校教务登录页"><span><ShieldCheck size={15} aria-hidden="true"/>教务官网 ↗</span></a>
        <span>非官方工具 · 不保存密码</span>
      </div>
    </section>
  );
}

export function LoginOverlay() {
  const snap = useSnapshot(state);
  const [services,setServices]=useState(()=>location.hash==="#services");
  useEffect(()=>{
    const update=()=>setServices(location.hash==="#services");
    window.addEventListener("hashchange",update);
    return ()=>window.removeEventListener("hashchange",update);
  },[]);
  if (!snap.auth.loginVisible) return null;
  const switching = Boolean(snap.bootstrap?.authenticated);
  if(services&&!switching&&!snap.auth.busy)return <PublicServices/>;
  return (
    <div id="login-overlay" className="fixed inset-0 z-[100] overflow-y-auto">
      <div className="login-shell">
        <header className="login-mast">
          <div className="login-brand"><CampusMark />浙师大综合教务助手</div>
          {switching?<span className="login-local"><Monitor size={15} aria-hidden="true"/>本机模式</span>:
            <a className="public-launch" href="#services">免登录信息中心 <ArrowRight size={15}/></a>}
        </header>
        <main className="login-main">
          <CampusScene />
          <LoginForm switching={switching} />
          <nav className="login-shortcuts" aria-label="免登录服务">
            <HandbookButton login />
            <CampusButton login />
          </nav>
        </main>
      </div>
    </div>
  );
}
