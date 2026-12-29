import { cp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

const source = import.meta.dirname;
export const packagedRuntime =
  "dist/nsh/AMDM Desktop Preview.app/Contents/Resources/nsh/assets/runtime";
export const nshEnv = {
  ...process.env,
  PATH: process.env.PATH + ":" + resolve("out/nsh-tools/nsh/bin"),
};

export async function stageHost(stage, local) {
  const config = JSON.parse(await readFile(join(source, "nsh.json"), "utf8"));
  // Development hosts serve assets over HTTP. Only grant execution of the
  // local runtime used by this host, never paths supplied by a WebView.
  if (local) {
    delete config.assets;
    config.capabilities.process = { execute: [local.node] };
  }
  await cp(join(source, "tsconfig.json"), join(stage, "tsconfig.json"));
  await cp(join(source, "App.tsx"), join(stage, "App.tsx"));
  await writeFile(join(stage, "nsh.json"), JSON.stringify(config));
  const runtime = local ?? {
    node: "asset:/runtime/node",
    server: "asset:/runtime/server.js",
  };
  await writeFile(
    join(stage, "runtime.ts"),
    "export const runtime = " + JSON.stringify(runtime) + ";\n",
  );
  return config;
}
