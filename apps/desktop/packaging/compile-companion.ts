import { join } from "node:path";

// Playwright Core resolves these from its installation directory. A compiled
// Bun executable has no node_modules and must not depend on the build server.
// Only rewrite the pinned release's two package-root lookups. Fail the build
// if a dependency update changes them.
const outfile = process.argv[2];
if (!outfile) throw Error("Specify a companion output file");
const embedded = new Set<string>();
await Bun.build({
  entrypoints: [join(import.meta.dir, "companion.ts")],
  target: "bun",
  compile: {
    outfile,
    autoloadDotenv: false,
    autoloadBunfig: false,
    ...(process.platform === "win32" ? { windows: { hideConsole: true } } : {}),
  },
  external: ["chromium-bidi/*"],
  plugins: [
    {
      name: "embed-playwright-metadata",
      setup(builder) {
        builder.onLoad(
          {
            filter:
              /[\\/]playwright-core[\\/]lib[\\/](coreBundle|package|serverRegistry)\.js$/,
          },
          async ({ path }) => {
            const source = await Bun.file(path).text();
            const contents = source.replace(
              /require\(import_path\d*\.default\.join\(packageRoot, "(package|browsers)\.json"\)\)/g,
              (_, name: string) => {
                embedded.add(name);
                return `require("../${name}.json")`;
              },
            );
            return { contents, loader: "js" };
          },
        );
      },
    },
  ],
});
if (!embedded.has("package") || !embedded.has("browsers"))
  throw Error("Review Playwright Core metadata lookups after a version change");
