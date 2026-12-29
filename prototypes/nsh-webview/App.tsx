import { Clipboard, mount, signal, Text, WebView } from "nsh";
import { AlertDialog } from "nsh/base";
import {
  Application,
  currentWindow,
  FileDialog,
  openPath,
  revealPath,
  Window,
  type FileFilter,
} from "nsh/desktop";
import { promptForUpdate } from "nsh/updater";
import { spawn } from "process";
import { runtime } from "./runtime";

interface Session {
  origin: string;
  token: string;
}
interface Request {
  id: number;
  method:
    | "openFile"
    | "openFolder"
    | "saveFile"
    | "confirm"
    | "settings"
    | "update"
    | "copy"
    | "openPath"
    | "revealPath";
  options: {
    text: string;
    path: string;
    title?: string;
    directory?: string;
    filters?: FileFilter[];
    fileName?: string;
    message: string;
    detail: string;
    buttons: string[];
    cancelId: number;
    quiet: boolean;
  };
}

function Page(props: { session: Session; settings?: boolean }) {
  const window = currentWindow();
  const error = signal("");
  function titleBar({ data }: { data: string }) {
    const mode = window.state()?.mode;
    if (mode === "fullScreen") return;
    if (data === "zoom" && !props.settings) {
      window.setMode(mode === "maximized" ? "normal" : "maximized");
    }
    const match = /^move (-?\d+) (-?\d+)$/.exec(data);
    if (match && mode === "normal")
      window.setBounds({
        origin: { x: Number(match[1]), y: Number(match[2]) },
      });
  }
  return error() ? (
    <Text>{error()}</Text>
  ) : (
    <WebView
      class="flex-1"
      incognito
      allowOrigin={props.session.origin}
      ref={(view) =>
        view.load({
          src: props.session.origin + (props.settings ? "/#settings" : "/"),
          headers: { Authorization: "Bearer " + props.session.token },
        })
      }
      onMessage={titleBar}
      onError={(e) => error.set(e.message)}
    />
  );
}

function App() {
  const ready = signal<Session>();
  const failure = signal("");
  Application.setQuitMode("explicit");
  const server = spawn(runtime.node, [runtime.server], {
    lines: true,
    stdin: "pipe",
  });
  let quitting = false;
  let exited = false;
  function quit() {
    if (exited) return Application.quit();
    if (quitting) return;
    quitting = true;
    server.write('{"method":"quit"}\n');
  }
  async function finish(confirm: boolean) {
    if (confirm) {
      const { action } = await AlertDialog.show({
        title: "Close AMDM?",
        description: "Disconnect all sessions and discard unsaved queries?",
        actions: [
          { id: "cancel", label: "Cancel", role: "cancel" },
          { id: "close", label: "Close AMDM", role: "destructive" },
        ],
      });
      if (action !== "close") {
        quitting = false;
        Application.cancelQuitRequest();
        return;
      }
    }
    server.end();
    setTimeout(() => Application.quit(), 10000);
  }
  async function handle({ method, options }: Request) {
    switch (method) {
      case "settings":
        Window.open(() => <Page session={ready()!} settings />, {
          id: "settings",
          title: "Settings",
          defaultSize: { width: 900, height: 620 },
          minSize: { width: 720, height: 500 },
          maximizable: false,
          titleBar: { style: "hidden", controlsOffset: { x: 13, y: 13 } },
        }).focus();
        return;
      case "copy":
        if ((await Clipboard.writeText(options.text)) === "failed")
          throw new Error("Clipboard write failed");
        return;
      case "openPath":
        return openPath(options.path);
      case "revealPath":
        return revealPath(options.path);
      case "openFile":
        return FileDialog.openFile(options);
      case "openFolder":
        return FileDialog.openFolder(options);
      case "saveFile":
        return FileDialog.saveFile(options);
      case "confirm": {
        const { action } = await AlertDialog.show({
          title: options.message,
          description: options.detail,
          actions: options.buttons.map((label, i) => ({
            id: String(i),
            label,
            role: i === options.cancelId ? "cancel" : "destructive",
          })),
        });
        return action == null ? options.cancelId : Number(action);
      }
      case "update":
        await promptForUpdate({ quiet: options.quiet });
        return true;
    }
  }
  server.on("stdout", (line) => {
    const message = JSON.parse(line);
    if (message.method === "ready") {
      ready.set(message);
      if (message.checkUpdates) void promptForUpdate({ quiet: true });
    } else if (message.method === "quit") void finish(message.confirm);
    else
      void handle(message).then(
        (result) =>
          server.write(JSON.stringify({ id: message.id, result }) + "\n"),
        (error) =>
          server.write(
            JSON.stringify({ id: message.id, error: String(error) }) + "\n",
          ),
      );
  });
  server.on("stderr", (line) => console.error(line));
  server.on("exit", () => {
    exited = true;
    if (quitting) Application.quit();
    else failure.set("Local server stopped.");
  });
  Application.on("quitRequest", quit);
  return (
    <Window
      id="main"
      title="AMDM Preview"
      defaultSize={{ width: 1440, height: 920 }}
      minSize={{ width: 980, height: 620 }}
      restoreBounds
      titleBar={{ style: "hidden", controlsOffset: { x: 13, y: 8 } }}
      closeOnPress={false}
      onClosePress={quit}
    >
      {failure() ? (
        <Text>{failure()}</Text>
      ) : ready() ? (
        <Page session={ready()!} />
      ) : (
        <Text>Starting AMDM…</Text>
      )}
    </Window>
  );
}
mount(App);
