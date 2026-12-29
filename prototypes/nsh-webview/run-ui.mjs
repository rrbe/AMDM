import { execFile } from "node:child_process";
import { cp, readFile, writeFile, appendFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import assert from "node:assert/strict";
import { isolatedEnv, nodeName, target } from "./platform.mjs";
import { packagedRuntime, stageHost, nshEnv } from "./host.mjs";

export async function runWebView(home, scenario, { iterations, backup }) {
  const stage = join(home, "host");
  const runtime = join(home, "runtime");
  await mkdir(stage);
  await cp(packagedRuntime, runtime, { recursive: true });
  const server = join(runtime, "isolated.mjs");
  await writeFile(
    server,
    "Object.assign(process.env, " +
      JSON.stringify(isolatedEnv(home)) +
      '); await import("./server.js")',
  );
  await stageHost(stage, { node: join(runtime, nodeName), server });
  // Report via the test host only. The installed app has no test endpoint or
  // script evaluation capability. Mark completion after receiving the result.
  const host = join(stage, "App.tsx");
  let entry = await readFile(host, "utf8");
  if (backup) {
    // Supply the synthetic encrypted backup and a disposable key only in this copy.
    await writeFile(
      join(runtime, "credential-key.cjs"),
      "module.exports = async () => Buffer.alloc(32, 1);",
    );
    const picker = "return FileDialog.openFile(options);";
    assert.ok(entry.includes(picker));
    entry = entry.replace(
      picker,
      () => "return " + JSON.stringify(backup) + ";",
    );
  }
  const handler = "onMessage={titleBar}";
  assert.ok(entry.includes(handler));
  await writeFile(
    host,
    entry.replace(
      handler,
      `onMessage={event=>{
    if(event.data.startsWith("AMDM_RESULT ")) console.log(event.data)
    else titleBar(event)
  }}`,
    ),
  );
  await appendFile(
    join(runtime, "web/preload.js"),
    `
;(() => {
  if (location.hash === '#settings') return
  const finish = result => {
    window.nsh.postMessage("AMDM_RESULT " + JSON.stringify(result))
    window.api.app.openSettings()
  }
  const errors = []
  addEventListener('error',e=>errors.push(e.message))
  addEventListener('unhandledrejection',e=>errors.push(String(e.reason)))
  ;(${scenario})(${iterations ?? Boolean(backup)}).then(value=>finish({value,errors}),e=>finish({error:String(e),stack:e.stack,errors}))
})()
`,
  );
  const run = promisify(execFile)("nsh", ["test", "--target", target, host], {
    env: nshEnv,
    timeout: 40000,
  });
  run.child.stdin.end(
    'await app.waitUntil(()=>app.windowIds().includes("settings"),{timeout:28000});\n',
  );
  const { stdout, stderr } = await run;
  const line = (stdout + "\n" + stderr)
    .split("\n")
    .find((s) => s.includes("AMDM_RESULT "));
  assert.ok(line, "Missing WebView result");
  const result = JSON.parse(line.split("AMDM_RESULT ")[1]);
  assert.ok(!result.error, result.error + "\n" + result.stack);
  assert.deepEqual(result.errors, []);
  return result.value;
}
