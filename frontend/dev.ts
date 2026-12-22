import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const PYTHON_API = process.env.JWXT_API_ORIGIN ?? "http://127.0.0.1:8765";
const PORT = Number(process.env.JWXT_FRONTEND_PORT ?? 5173);

if (!/^http:\/\/(?:127\.0\.0\.1|localhost):\d{1,5}$/.test(PYTHON_API)) {
  throw new Error("JWXT_API_ORIGIN must use a loopback HTTP address and port");
}
const server = await createServer({
  root: "frontend",
  configFile: false,
  plugins: [tailwindcss(), react()],
  resolve: {
    alias: {
      "@": import.meta.dir + "/src",
    },
  },
  server: {
    host: "127.0.0.1",
    port: PORT,
    strictPort: true,
    cors: false,
    proxy: {
      "/api": {
        target: PYTHON_API,
        changeOrigin: true,
        configure(proxy) {
          proxy.on("proxyReq", (outgoing, incoming) => {
            // Only relay a same-origin local UI request as the backend's own origin.
            if (incoming.headers.host === `127.0.0.1:${PORT}` &&
                incoming.headers.origin === `http://127.0.0.1:${PORT}`) {
              outgoing.setHeader("Origin", PYTHON_API);
            }
          });
        },
      },
    },
  },
});

await server.listen();
console.log(`Frontend dev server: http://127.0.0.1:${PORT}`);
console.log(`Proxying /api/* to ${PYTHON_API}`);
