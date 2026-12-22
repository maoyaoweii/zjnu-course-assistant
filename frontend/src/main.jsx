import { startHandbookSync } from "./features/handbook/handbook.js";
import * as monaco from "monaco-editor/esm/vs/editor/editor.api.js";
import "monaco-editor/min/vs/editor/editor.main.css";
import "monaco-editor/esm/vs/basic-languages/html/html.contribution.js";
import "monaco-editor/esm/vs/language/json/monaco.contribution.js";
import editorWorker from "monaco-editor/esm/vs/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/esm/vs/language/json/json.worker?worker";
import { createRoot } from "react-dom/client";
import { AppProvider } from "./app/app-context.jsx";
import App from "./App.jsx";
import "./styles/index.css";
import { createApp } from "./app/create-app.js";

window.MonacoEnvironment = {
  getWorker(_, label) {
    if (label === "json") return new jsonWorker();
    return new editorWorker();
  },
};

void monaco;

async function main() {
  startHandbookSync();
  const app = createApp();
  const root = createRoot(document.getElementById("app"));
  try {
    await app.auth.loadBootstrap();
  } catch {
    root.render(
      <main className="grid min-h-dvh place-items-center bg-[#0b111b] p-5 text-slate-100">
        <section role="alert" className="max-w-md rounded-2xl border border-white/10 bg-[#141c29] p-8">
          <h1 className="text-xl font-semibold">浙师大综合教务助手</h1>
          <p className="my-5 text-sm leading-6 text-slate-300">暂时无法载入工作台。请确认本机服务正在运行，然后重试。</p>
          <button type="button" className="rounded-lg bg-sky-300 px-4 py-2 text-sm font-medium text-slate-950 hover:bg-sky-200" onClick={() => window.location.reload()}>重新加载</button>
        </section>
      </main>
    );
    return;
  }
  root.render(<AppProvider value={app}><App /></AppProvider>);
}

main().catch((error) => {
  console.error(error);
  alert(error.message || String(error));
});
