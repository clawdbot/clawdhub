import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { devtools } from "@tanstack/devtools-vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig, type Plugin } from "vite";
import { copyOgAssets } from "./scripts/copy-og-assets.ts";
import { analyticsReleaseDefine } from "./scripts/lib/frontendBuildMetadata.ts";
import { patchArkSafariInOperator } from "./scripts/lib/safariInOperator.ts";
import vercelConfig from "./vercel.json" with { type: "json" };

const require = createRequire(import.meta.url);

const convexEntry = require.resolve("convex");
const convexRoot = dirname(dirname(dirname(convexEntry)));
const convexReactPath = join(convexRoot, "dist/esm/react/index.js");
const convexBrowserPath = join(convexRoot, "dist/esm/browser/index.js");
const convexValuesPath = join(convexRoot, "dist/esm/values/index.js");
const convexAuthReactPath = require.resolve("@convex-dev/auth/react");

const relayHtml = "/oauth/relay/relay.html";
const relayHeaders = Object.fromEntries(
  vercelConfig.headers
    .find((rule) => rule.source === "/oauth/relay/:path*")!
    .headers.map(({ key, value }) => [key, value]),
);

function handleRollupWarning(
  warning: { code?: string; message: string; id?: string },
  warn: (warning: { code?: string; message: string; id?: string }) => void,
) {
  if (
    warning.code === "MODULE_LEVEL_DIRECTIVE" &&
    warning.id?.includes("node_modules") &&
    /use client/i.test(warning.message)
  ) {
    return;
  }
  if (
    warning.code === "UNUSED_EXTERNAL_IMPORT" &&
    /@tanstack\/start-|@tanstack\/router-core\/ssr\/(client|server)/.test(warning.message)
  ) {
    return;
  }
  if (warning.code === "EMPTY_BUNDLE" || /Generated an empty chunk/i.test(warning.message)) {
    return;
  }
  warn(warning);
}

function copyOgAssetsPlugin(): Plugin {
  return {
    name: "copy-og-assets",
    apply: "build",
    async closeBundle() {
      await copyOgAssets();
    },
  };
}

const config = defineConfig({
  define: analyticsReleaseDefine,
  environments: {
    client: {
      build: {
        rolldownOptions: {
          output: {
            // Deployment metadata hashes this specific browser module. Keep its chunk
            // name stable rather than relying on the bundler's automatic chunk names.
            codeSplitting: {
              groups: [{ name: "runtimeEnv", test: /\/src\/lib\/runtimeEnv\.ts$/ }],
            },
          },
        },
      },
    },
  },
  resolve: {
    dedupe: ["convex", "@convex-dev/auth", "react", "react-dom"],
    alias: {
      "convex/react": convexReactPath,
      "convex/browser": convexBrowserPath,
      "convex/values": convexValuesPath,
      "@convex-dev/auth/react": convexAuthReactPath,
      // MarkdownPreview uses Shiki's JavaScript engine; keep rehype from
      // selecting the WASM-only `shiki/core` export condition.
      "shiki/core": "shiki/dist/core.mjs",
    },
    // Use native Vite tsconfig paths resolution instead of the plugin
    tsconfigPaths: true,
  },
  optimizeDeps: {
    include: ["convex/react", "convex/browser"],
  },
  plugins: [
    patchArkSafariInOperator(),
    devtools(),
    nitro({
      serverDir: "server",
      // Nitro only emits CDN rewrites for external proxies. On Vercel resolve
      // these aliases at the edge, before the filesystem/SSR fallback; the
      // Node preset uses an internal subrequest to the same static file.
      vercel: {
        config: {
          version: 3,
          routes: [
            { src: "^/oauth/relay/(?:start|callback)$", dest: relayHtml, headers: relayHeaders },
          ],
        },
      },
      routeRules: {
        "/oauth/relay/start": { proxy: relayHtml },
        "/oauth/relay/callback": { proxy: relayHtml },
        "/oauth/relay/**": { headers: relayHeaders },
      },
      handlers: [
        { route: "/api/analytics-consent", handler: "./server/handlers/analyticsConsent.ts" },
        { route: "/api/**", handler: "./server/handlers/convexProxy.ts" },
        { route: "/v1/feeds/**", handler: "./server/handlers/convexProxy.ts" },
      ],
      rollupConfig: {
        onwarn: handleRollupWarning,
      },
    }),
    tailwindcss(),
    tanstackStart(),
    viteReact(),
    copyOgAssetsPlugin(),
  ],
  build: {
    // Keep the shipped client bundle parseable in Safari/WebKit.
    target: "safari15",
    chunkSizeWarningLimit: 900,
    rollupOptions: {
      onwarn: handleRollupWarning,
    },
  },
});

export default config;
