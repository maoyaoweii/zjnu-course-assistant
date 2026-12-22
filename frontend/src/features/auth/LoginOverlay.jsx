import { HandbookButton } from "../handbook/Handbook.jsx";
import { useState } from "react";
import { useSnapshot } from "valtio";
import { ArrowRight, CalendarCheck2, LoaderCircle, LockKeyhole, Monitor, X } from "lucide-react";
import { useAppContext } from "../../app/app-context.jsx";
import { state } from "../../app/state.js";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Tabs, TabsList, TabsPanel, TabsTab } from "../../components/ui/tabs";
import { LOGIN_URL } from "./auth.js";

function LoginForm({ switching }) {
  const app = useAppContext();
  const { busy, loginStatus } = useSnapshot(state.auth);
  const [method, setMethod] = useState("password");
  const cookie = method === "cookie";

  function submit(event) {
    event.preventDefault();
    if (state.auth.busy) return;
    const form = event.currentTarget;
    const fields = new FormData(form);
    // 敏感信息仅用于这一次提交，不写入全局状态或本地存储。
    form.elements.namedItem(cookie ? "cookies" : "password").value = "";
    app.auth.login(method, fields).then(() => {
      if (!state.auth.loginStatus) form.reset();
    }).catch(app.showError);
  }

  return (
    <section aria-labelledby="login-title" className="relative my-auto w-full max-w-[416px] rounded-2xl border border-white/10 bg-[#141c29] p-6 text-slate-100 shadow-2xl shadow-black/30 sm:p-8">
      <div className="mb-6 flex items-center justify-between">
        <span className="grid size-11 place-items-center rounded-xl border border-sky-300/20 bg-sky-300/10 text-sky-300">
          <CalendarCheck2 className="size-6" aria-hidden="true" />
        </span>
        <span className="ml-auto flex items-center gap-1.5 text-xs text-slate-400">
          <Monitor className="size-3.5" aria-hidden="true" />本机模式
        </span>
        {switching && (
          <Button variant="ghost" size="icon" className="ml-2" disabled={busy} aria-label="取消切换账号" onClick={() => app.auth.switchAccount(false)}>
            <X />
          </Button>
        )}
      </div>
      <h1 id="login-title" className="text-2xl font-semibold tracking-tight">浙师大综合教务助手</h1>
      <p className="mt-2 text-sm leading-5 text-slate-400">
        {switching ? "提交后将退出当前账号，登录新账号。" : "使用浙江师范大学教务系统账号登录"}
      </p>

      <form autoComplete="off" onSubmit={submit} className="mt-6" aria-busy={busy}>
        <Tabs value={method} onValueChange={(value) => {
          if (busy) return;
          state.auth.loginStatus = "";
          setMethod(value);
        }}>
          <TabsList aria-label="登录方式" className="mb-5 w-full bg-black/20 p-1 text-slate-400">
            <TabsTab className="flex-1 data-active:text-sky-200" value="password" disabled={busy}>学号密码</TabsTab>
            <TabsTab className="flex-1 data-active:text-sky-200" value="cookie" disabled={busy}>Cookie 登录</TabsTab>
          </TabsList>
          <TabsPanel value="password" className="space-y-4">
            <div className="grid gap-2">
              <Label htmlFor="student-number">学号</Label>
              <Input nativeInput size="lg" id="student-number" name="studentNumber" placeholder="请输入学号" enterKeyHint="next" autoCorrect="off" autoCapitalize="none" autoComplete="off" spellCheck={false} disabled={busy || cookie} required />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="password">密码</Label>
              <Input nativeInput size="lg" id="password" name="password" type="password" placeholder="请输入教务系统密码" enterKeyHint="go" autoComplete="off" disabled={busy || cookie} required />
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
          className="mt-6 w-full border-sky-300 bg-sky-300 text-sm font-semibold text-slate-950 shadow-none hover:bg-sky-200"
        >
          {busy ? <><LoaderCircle className="animate-spin" />正在登录…</> : <>{switching ? "切换账号" : "登录"}<ArrowRight /></>}
        </Button>
      </form>
      <HandbookButton login />
      <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-4 text-xs text-slate-400">
        <span className="flex items-center gap-1.5" title={LOGIN_URL}>
          <LockKeyhole className="size-3.5 text-emerald-300" aria-hidden="true" />
          {new URL(LOGIN_URL).hostname}
        </span>
        <span>非官方工具 · 不保存密码</span>
      </div>
    </section>
  );
}

export function LoginOverlay() {
  const snap = useSnapshot(state);
  if (!snap.auth.loginVisible) return null;
  const switching = Boolean(snap.bootstrap?.authenticated);
  return (
    <div id="login-overlay" className="fixed inset-0 z-[100] flex flex-col items-center overflow-y-auto bg-[#0b111b] bg-[radial-gradient(ellipse_at_top,#15273c,transparent_65%)] p-4">
      <LoginForm switching={switching} />
    </div>
  );
}
