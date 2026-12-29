// Build-time platform adapter for the desktop stores and registered IPC handlers.
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { homedir } from "node:os";
import { profilePath } from "./platform.mjs";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";

export const profile = profilePath(homedir(), process.env);
export const app = {
  getPath: (name) =>
    name === "downloads" ? join(homedir(), "Downloads") : profile,
  getLocale: () => Intl.DateTimeFormat().resolvedOptions().locale,
};

let key, pendingKey;
export async function loadKey(create) {
  if (key) return;
  // Serialize first use so concurrent saves never create different keys.
  pendingKey ??= import("./credential-key.cjs").then(({ default: load }) =>
    load(create),
  );
  try {
    const bytes = await pendingKey;
    if (bytes.length !== 32)
      throw new Error("Invalid connection encryption key");
    key = bytes;
  } finally {
    pendingKey = undefined;
  }
}
export const safeStorage = {
  isEncryptionAvailable() {
    if (!key) throw new Error("Credential store unavailable");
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

/**
 * @typedef {import('node:events').EventEmitter & {
 *   id: number, page: string, isDestroyed(): boolean, send(channel: string, data: unknown): void
 * }} WebContents
 * @typedef {{webContents: WebContents, isDestroyed(): boolean}} BrowserWindow
 * @typedef {{title?: string, defaultPath?: string, properties: string[], filters?: {name: string, extensions: string[]}[]}} OpenDialogOptions
 * @typedef {{type: string, title: string, message: string, detail: string, buttons: string[], defaultId: number, cancelId: number, noLink: boolean}} MessageBoxOptions
 */
/** @type {Map<string, BrowserWindow>} */
export const windows = new Map();
export const handlers = new Map();
export const ipcMain = {
  /** @param {(event: {sender: WebContents}, ...args: any[]) => unknown} handler */
  handle: (channel, handler) => handlers.set(channel, handler),
};
export const BrowserWindow = {
  getAllWindows: () => Array.from(windows.values()),
  fromWebContents: (sender) => windows.get(sender.page) ?? null,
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
  /** @returns {Promise<{canceled: boolean, filePaths: string[]}>} */
  async showOpenDialog(...args) {
    const { properties, title, filters, defaultPath } = args.at(-1);
    const folder = properties.includes("openDirectory");
    const directory =
      defaultPath && (folder ? defaultPath : dirname(defaultPath));
    const path = await native(folder ? "openFolder" : "openFile", {
      title,
      filters,
      directory: directory && isAbsolute(directory) ? directory : undefined,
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
  writeText: (text) => native("copy", { text }),
};
export const shell = {
  async openPath(path) {
    await native("openPath", { path });
    return "";
  },
  showItemInFolder(path) {
    native("revealPath", { path }).catch(console.error);
  },
};
