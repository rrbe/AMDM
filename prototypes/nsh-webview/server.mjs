import { randomBytes } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { serveStatic } from "../../src/web/server";
import { IPC } from "../../src/shared/ipc";
import { registerUpdatesIpc } from "./updates.mjs";
import { registerIpc } from "../../src/main/ipc/registerIpc";
import { connectionStore } from "../../src/main/store/connectionStore";
import { queryStore } from "../../src/main/store/queryStore";
import { settingsStore } from "../../src/main/store/settingsStore";
import { schemaStore } from "../../src/main/store/schemaStore";
import { sessionManager } from "../../src/main/mongo/desktopSession";
import { shutdownImports } from "../../src/main/io/importer";
import { serializerPool } from "../../src/main/workers/serializerPool";
import {
  handlers,
  windows,
  listen,
  profile,
  loadKey,
  native,
} from "./desktop.mjs";

await mkdir(profile, { recursive: true, mode: 0o700 });
for (const store of [connectionStore, queryStore, settingsStore, schemaStore])
  store.init();
if (
  connectionStore
    .listConnections()
    .some(
      (c) =>
        c.hasPassword ||
        c.hasSshPassword ||
        c.hasSshPassphrase ||
        c.hasJumpSshPassphrase,
    )
)
  await loadKey(false);
registerIpc(() => {
  void native("settings").catch(console.error);
});
registerUpdatesIpc();
handlers.set(IPC.appWorkspaceChanged, (event, hasContent) => {
  event.sender.hasContent = hasContent === true;
});

const web = join(import.meta.dirname, "web");
const server = createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const host = "127.0.0.1:" + server.address().port;
const origin = "http://" + host;
const token = randomBytes(32).toString("hex");
const cookie = "amdm=" + randomBytes(32).toString("hex");

let nextOwnerId = 0;
function subscribe(id, res) {
  if (windows.has(id) || windows.size >= 2) return res.writeHead(409).end();
  const sender = Object.assign(new EventEmitter(), {
    id: ++nextOwnerId,
    page: id,
    isDestroyed: () => res.destroyed || res.writableEnded,
    send: (channel, data) =>
      res.write("data: " + JSON.stringify([channel, data]) + "\n\n"),
  });
  windows.set(id, { webContents: sender, isDestroyed: sender.isDestroyed });
  res.once("close", () => {
    windows.delete(id);
    sender.emit("destroyed");
  });
  res.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-store",
  });
  res.write(": ready\n\n");
}

async function invoke(sender, req, res) {
  try {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 32 * 1024 * 1024) throw new Error("Request exceeds 32 MiB");
      chunks.push(chunk);
    }
    const [channel, ...args] = JSON.parse(
      Buffer.concat(chunks).toString("utf8"),
    );
    const handler = handlers.get(channel);
    if (!handler || sender.isDestroyed())
      throw new Error("Unknown desktop request");
    const [c] = args;
    if (
      channel === IPC.connectionsImportApply ||
      (channel === IPC.connectionsSave &&
        (c.password || c.sshPassword || c.sshPassphrase || c.jumpSshPassphrase))
    )
      await loadKey(true);
    const value = await handler({ sender }, ...args);
    if (channel === IPC.settingsUpdate) {
      for (const { webContents } of windows.values())
        if (webContents !== sender) webContents.send("settings:sync", value);
    }
    res.end(JSON.stringify({ value }));
  } catch (e) {
    res.end(JSON.stringify({ error: e.message }));
  }
}

server.on("request", (req, res) => {
  if (
    req.headers.host !== host ||
    (req.headers.origin && req.headers.origin !== origin)
  )
    return res.writeHead(403).end();
  if (
    req.url === "/" &&
    req.method === "GET" &&
    req.headers.authorization === "Bearer " + token
  ) {
    res.setHeader("Set-Cookie", cookie + "; HttpOnly; SameSite=Strict; Path=/");
  } else if (req.headers.cookie !== cookie) return res.writeHead(403).end();
  const route = /^\/(events|invoke)\/([0-9a-f-]{36})$/.exec(req.url);
  if (route?.[1] === "events" && req.method === "GET")
    return subscribe(route[2], res);
  if (
    route?.[1] === "invoke" &&
    req.method === "POST" &&
    req.headers.origin === origin &&
    req.headers["content-type"] === "application/json"
  ) {
    const win = windows.get(route[2]);
    if (!win) return res.writeHead(403).end();
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Cache-Control", "no-store");
    return void invoke(win.webContents, req, res);
  }
  if (req.method === "GET" && req.url === "/appearance.css") {
    const theme = settingsStore.get().theme;
    res.writeHead(200, {
      "Content-Type": "text/css",
      "Cache-Control": "no-store",
    });
    const dark = "body:has(#root:empty){background: #212124}";
    return res.end(
      theme === "system"
        ? "@media(prefers-color-scheme:dark){" + dark + "}"
        : theme === "dark"
          ? dark
          : "",
    );
  }
  if (req.method === "GET") return serveStatic(web, req, res);
  res.writeHead(404).end();
});

let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  const closed = new Promise((resolve) => server.close(resolve));
  server.closeAllConnections();
  await Promise.all([closed, shutdownImports(), sessionManager.shutdown()]);
  serializerPool.dispose();
  process.stdin.destroy();
}
process.once("SIGTERM", shutdown);
listen(() => {
  const confirm =
    settingsStore.get().confirmBeforeQuit &&
    (sessionManager.hasActiveSessions() ||
      Array.from(windows.values()).some((w) => w.webContents.hasContent));
  console.log(JSON.stringify({ method: "quit", confirm }));
}, shutdown);
console.log(
  JSON.stringify({
    method: "ready",
    origin,
    token,
    checkUpdates: __HAS_FEED__ && settingsStore.get().automaticUpdateChecks,
  }),
);
