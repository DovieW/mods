import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { defineConfig } from "wxt";
import sourceManifest from "./manifest.json";
import {
  browserCommandId,
  commands,
  isAssignableCommand,
} from "./src/core/actions/catalog";
import { validateShortcutSnapshot } from "./src/features/shortcut-setup/adapters/snapshots";
import { modIconNames } from "./src/ui/mod-icon-names";
import { verifyOutput } from "./scripts/checks/wxt-output.mjs";

const { manifest_version: manifestVersion, ...manifest } = sourceManifest;
const youtubeClientId = process.env.BROWSER_MODS_YOUTUBE_CLIENT_ID?.trim();
if (
  youtubeClientId &&
  !/^[\w-]+\.apps\.googleusercontent\.com$/.test(youtubeClientId)
)
  throw Error(
    "BROWSER_MODS_YOUTUBE_CLIENT_ID must be a Google OAuth client ID.",
  );
const youtubeManifest = youtubeClientId
  ? {
      oauth2: {
        client_id: youtubeClientId,
        scopes: ["https://www.googleapis.com/auth/youtube.readonly"],
      },
    }
  : {};
// Keep document favicons separate from Chrome's extension and menu icons.
const newTabFavicons = {
  16: "new-tab-favicon-16.png",
  32: "new-tab-favicon.png",
};
const newTabManifest = {
  chrome_url_overrides: { newtab: "newtab.html" },
  icons: sourceManifest.icons,
  action: { ...sourceManifest.action, default_icon: sourceManifest.icons },
};
const labelsPath = process.env.BROWSER_MODS_SHORTCUT_LABELS;
const preferred = labelsPath
  ? validateShortcutSnapshot(JSON.parse(readFileSync(labelsPath, "utf8")))
      .bindings
  : {};

const manifestCommands = Object.fromEntries(
  Object.entries(commands)
    .filter(([id]) => isAssignableCommand(id))
    .map(([id, { shortcutGroup, description, ...binding }]) => [
      browserCommandId(id, shortcutGroup),
      {
        ...binding,
        description: [
          shortcutGroup,
          description,
          // Older snapshots give the visible capture the full-page shortcut.
          id === "copy-screenshot" ? commands[id].suggested_key : preferred[id],
        ]
          .filter(Boolean)
          .join(" - "),
      },
    ]),
);

export default defineConfig({
  srcDir: "src",
  manifestVersion: manifestVersion as 3,
  imports: false,
  manifest: { ...manifest, ...youtubeManifest, commands: manifestCommands },
  webExt: { disabled: true },
  vite: () => ({
    resolve: {
      alias: [
        { find: /^react$/, replacement: "@tanstack/redact" },
        { find: /^react-dom$/, replacement: "@tanstack/redact/dom" },
        {
          find: /^react-dom\/client$/,
          replacement: "@tanstack/redact/dom-client",
        },
        {
          find: /^react\/jsx-(dev-)?runtime$/,
          replacement: "@tanstack/redact/jsx-runtime",
        },
      ],
    },
    oxc: { jsx: { runtime: "automatic" } },
    build: {
      target: `chrome${sourceManifest.minimum_chrome_version}`,
      modulePreload: { polyfill: false },
    },
    plugins: [
      {
        name: "browser-mods:dark-reader-runtime",
        enforce: "pre",
        transform(code, id) {
          if (
            /\/darkreader\/darkreader\.m?js$/.test(id.replaceAll("\\", "/"))
          ) {
            // The standalone library supplies its own message bus for fetching
            // styles. Keep it independent of Chrome's real runtime messaging.
            // The standalone build unconditionally appends an inline proxy
            // script, even with both proxy flags off. MV3 blocks that script.
            const proxy =
              /\{\s*const proxyScript = createOrUpdateScript\("darkreader--proxy"\);[^{}]*?proxyScript\.append\([\s\S]*?proxyScript\.remove\(\);\s*\}/;
            if (!proxy.test(code))
              throw Error(
                "Review Dark Reader proxy injection after library update",
              );
            return (
              "const chrome = { runtime: {} };\n" + code.replace(proxy, "")
            );
          }
        },
      },
      verifyOutput(),
    ],
  }),
  hooks: {
    "build:publicAssets": (_wxt, files) => {
      for (const name of modIconNames) {
        const relativeDest = `mod-icons/${name}.svg`;
        files.push({
          absoluteSrc: resolve("src/ui", relativeDest),
          relativeDest,
        });
      }
      for (const name of Object.values(newTabFavicons))
        files.push({
          absoluteSrc: resolve("src/features/new-tab/ui", name),
          relativeDest: name,
        });
      for (const name of [
        "popup.css",
        "PRIVACY.md",
        "LICENSE",
        "THIRD-PARTY-NOTICES",
        "logo16.png",
        "logo48.png",
        "logo128.png",
        "themes/dovies-theme.zip",
      ]) {
        files.push({ absoluteSrc: resolve(name), relativeDest: name });
      }
      files.push({
        absoluteSrc: resolve("node_modules/@mozilla/readability/LICENSE.md"),
        relativeDest: "third-party/readability-LICENSE",
      });
      for (const library of [
        "mediabunny",
        "darkreader",
        "turndown",
        "turndown-plugin-gfm",
        "acorn",
        "acorn-walk",
        "openai",
        "groq-sdk",
        "@doview/kol-speech",
        "@deepgram/sdk",
        "assemblyai",
        "@elevenlabs/client",
      ])
        files.push({
          absoluteSrc: resolve("node_modules", library, "LICENSE"),
          relativeDest: "third-party/" + library + "-LICENSE",
        });
      for (const packageName of ["agents-core", "agents-openai"])
        files.push({
          absoluteSrc: resolve("node_modules/@openai", packageName, "LICENSE"),
          relativeDest: "third-party/openai-" + packageName + "-LICENSE",
        });
      files.push({
        absoluteSrc: resolve("src/features/workspace/ui/workspace.css"),
        relativeDest: "workspace.css",
      });
      files.push({
        absoluteSrc: resolve("src/ui/form-controls.css"),
        relativeDest: "form-controls.css",
      });
      files.push({
        absoluteSrc: resolve(
          "src/features/selection-highlight/ui/highlight.css",
        ),
        relativeDest: "selection-highlight.css",
      });
      const theme = resolve("node_modules/@doview/mods-shared/design/styles");
      for (const entry of readdirSync(theme, { withFileTypes: true })) {
        if (entry.isFile() && entry.name.endsWith(".css"))
          files.push({
            absoluteSrc: resolve(theme, entry.name),
            relativeDest: `theme/${entry.name}`,
          });
      }
    },
    "build:manifestGenerated": (_wxt, generated) => {
      // This is our shortcut history page, never a Chrome history override.
      delete generated.chrome_url_overrides;
      generated.options_ui = sourceManifest.options_ui;
      if (generated.action)
        generated.action.default_title = sourceManifest.action.default_title;
      Object.assign(generated, newTabManifest);
    },
    "build:done": (wxt, output) => {
      if (wxt.config.command !== "build") return;
      const expected = {
        ...sourceManifest,
        ...youtubeManifest,
        commands: manifestCommands,
        ...newTabManifest,
      };
      const generated = JSON.parse(JSON.stringify(output.manifest));
      if (!isDeepStrictEqual(generated, expected))
        throw Error(
          "Generated Chrome manifest differs from the Browser Mods manifest and command catalog.",
        );
    },
    "vite:build:extendConfig": (entries, config) => {
      const output = config.build?.rollupOptions?.output;
      if (
        output &&
        !Array.isArray(output) &&
        entries.some((entry) => entry.inputPath.endsWith(".html"))
      )
        output.entryFileNames = "[name].js";
    },
  },
});
