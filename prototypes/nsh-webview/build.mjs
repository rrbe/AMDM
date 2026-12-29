import { execFileSync } from "node:child_process";
import { cp, mkdir, rm, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { build } from "esbuild";

const source = import.meta.dirname;
process.chdir(join(source, "../.."));
const stage = "out/nsh";
const runtime = join(stage, "runtime");
await rm(runtime, { recursive: true, force: true });
await mkdir(runtime, { recursive: true });
for (const name of ["App.tsx", "nsh.json", "tsconfig.json"]) {
  await cp(join(source, name), join(stage, name));
}
await cp(process.execPath, join(runtime, "node"));
await cp(
  join(dirname(process.execPath), "../LICENSE"),
  join(runtime, "node-LICENSE"),
);
const web = join(runtime, "web");
await cp("out/renderer", web, { recursive: true });
const html = join(web, "index.html");
await writeFile(
  html,
  (await readFile(html, "utf8")).replace(
    "<head>",
    '<head>\n    <link rel="stylesheet" href="/appearance.css">\n    <script defer src="/preload.js"></script>',
  ),
);
await build({
  entryPoints: ["src/preload/index.ts"],
  alias: { electron: join(source, "browser.mjs") },
  platform: "browser",
  tsconfig: "tsconfig.web.json",
  bundle: true,
  minify: true,
  outfile: join(web, "preload.js"),
});
execFileSync(
  "swiftc",
  ["-O", join(source, "keychain.swift"), "-o", join(runtime, "keychain")],
  { stdio: "inherit" },
);
const config = JSON.parse(await readFile(join(stage, "nsh.json"), "utf8"));
await cp("out/main/mongosh-runtime.mjs", join(runtime, "mongosh-runtime.mjs"));
await writeFile(join(runtime, "package.json"), '{"type":"module"}');
await build({
  entryPoints: {
    server: join(source, "server.mjs"),
    "import.worker": "src/main/workers/import.worker.ts",
    "serializer.worker": "src/main/workers/serializer.worker.ts",
  },
  outdir: runtime,
  platform: "node",
  target: "node22",
  bundle: true,
  alias: { electron: join(source, "desktop.mjs") },
  define: {
    __HAS_FEED__: JSON.stringify(
      !!config.updater?.publicKey &&
        !!(config.updater.url || config.updater.github),
    ),
  },
  plugins: [
    {
      name: "nsh-updates",
      setup(build) {
        build.onResolve({ filter: /^\.\/registerUpdatesIpc$/ }, () => ({
          path: join(source, "updates.mjs"),
        }));
      },
    },
  ],
  external: ["cpu-features", "@aws-sdk/client-s3"],
  format: "esm",
  splitting: true,
  minify: true,
  banner: {
    js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url); const __dirname = import.meta.dirname;',
  },
  tsconfig: "tsconfig.node.json",
});
execFileSync(
  "nsh",
  [
    "package",
    stage,
    "--target",
    "macos",
    "--icon",
    "build/icon.png",
    "--sign",
    "-",
    "--out",
    "dist/nsh",
  ],
  { stdio: "inherit" },
);
execFileSync("ditto", [
  "-c",
  "-k",
  "--keepParent",
  "dist/nsh/AMDM Desktop Preview.app",
  "dist/nsh/AMDM Desktop Preview.zip",
]);
