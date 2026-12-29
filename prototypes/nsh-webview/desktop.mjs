// Build-time platform adapter for the desktop stores and registered IPC handlers.
import { execFile, execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const run = promisify(execFile);
export const profile = join(
  homedir(),
  "Library/Application Support/AMDM Preview",
);
export const app = {
  getPath: (name) =>
    name === "downloads" ? join(homedir(), "Downloads") : profile,
  getLocale: () => Intl.DateTimeFormat().resolvedOptions().locale,
  isPackaged: false, // Sparkle belongs to the Electron bundle.
};

let key;
export async function loadKey(create) {
  if (!key) {
    const result = await run(
      join(import.meta.dirname, "keychain"),
      [create ? "create" : "read"],
      { encoding: "buffer", timeout: 30000 },
    );
    if (result.stdout.length !== 32) throw new Error("Invalid Keychain item");
    key = result.stdout;
  }
}
export const safeStorage = {
  isEncryptionAvailable() {
    if (!key) throw new Error("Keychain unavailable");
    return true;
  },
  encryptString(text) {
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    const data = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), data]);
  },
  decryptString(data) {
    const decipher = createDecipheriv("aes-256-gcm", key, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(12, 28));
    return Buffer.concat([
      decipher.update(data.subarray(28)),
      decipher.final(),
    ]).toString("utf8");
  },
};

export const windows = new Map();
export const handlers = new Map();
export const ipcMain = {
  handle: (channel, handler) => handlers.set(channel, handler),
};
export const BrowserWindow = {
  getAllWindows: () => Array.from(windows.values()),
  fromWebContents: (sender) => windows.get(sender.id),
  getFocusedWindow: () => null,
};

let serial = 0;
const pending = new Map();
export function listen(onQuit, onClose) {
  const input = createInterface({ input: process.stdin });
  input.once("close", onClose);
  input.on("line", (line) => {
    const { id, result, error, method } = JSON.parse(line);
    if (method === "quit") return onQuit();
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    clearTimeout(request.timer);
    if (error) request.reject(new Error(error));
    else request.resolve(result);
  });
}
export function native(method, options) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error("Native dialog timed out"));
    }, 300000);
    pending.set(id, { resolve, reject, timer });
    process.stdout.write(JSON.stringify({ id, method, options }) + "\n");
  });
}

export const dialog = {
  async showOpenDialog(...args) {
    const { properties, title, filters, defaultPath } = args.at(-1);
    const folder = properties.includes("openDirectory");
    const directory =
      defaultPath && (folder ? defaultPath : dirname(defaultPath));
    const path = await native(folder ? "openFolder" : "openFile", {
      title,
      filters,
      directory: directory?.startsWith("/") ? directory : undefined,
    });
    return { canceled: !path, filePaths: path ? [path] : [] };
  },
  async showSaveDialog(...args) {
    const { title, filters, defaultPath } = args.at(-1);
    const filePath = await native("saveFile", {
      title,
      filters,
      fileName: defaultPath,
    });
    return { canceled: !filePath, filePath };
  },
  async showMessageBox(...args) {
    const { message, detail, buttons, cancelId } = args.at(-1);
    return {
      response: await native("confirm", { message, detail, buttons, cancelId }),
    };
  },
};
export const clipboard = {
  writeText(text) {
    execFileSync("/usr/bin/pbcopy", [], { input: text, timeout: 5000 });
  },
};
export const shell = {
  async openPath(path) {
    await run("/usr/bin/open", [path], { timeout: 5000 });
    return "";
  },
  showItemInFolder(path) {
    run("/usr/bin/open", ["-R", path], { timeout: 5000 }).catch(console.error);
  },
};
