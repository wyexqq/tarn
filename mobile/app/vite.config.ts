import { defineConfig, loadEnv } from "vite";
import solid from "vite-plugin-solid";

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "VITE_");
  const relay = env.VITE_TARN_RELAY ?? "";
  const connect = ["'self'", relay ? new URL(relay).origin : ""].filter(Boolean).join(" ");
  return {
    plugins: [
      solid(),
      {
        name: "tarn-csp",
        transformIndexHtml: (html: string) => html.replace("__CONNECT_SRC__", connect),
      },
    ],
    build: { target: "es2022", outDir: "dist", assetsInlineLimit: 0, chunkSizeWarningLimit: 2000 },
    server: { host: "127.0.0.1", port: 5173 },
  };
});
