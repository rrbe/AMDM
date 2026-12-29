import { createDesktopApi } from "../../src/preload/desktopApi";
const page = crypto.randomUUID();
const listeners = new EventTarget();
const events = new EventSource("/events/" + page);
const ready = new Promise((resolve, reject) => {
  events.onopen = resolve;
  events.onerror = () => {
    events.close();
    reject(new Error("Desktop session disconnected"));
  };
});
events.onmessage = ({ data }) => {
  const [channel, value] = JSON.parse(data);
  if (channel === "settings:sync") {
    const bc = new BroadcastChannel("amdm-settings");
    bc.postMessage(value);
    bc.close();
  } else listeners.dispatchEvent(new CustomEvent(channel, { detail: value }));
};
window.addEventListener("pagehide", () => events.close(), { once: true });
async function invoke(channel, ...args) {
  await ready;
  const response = await fetch("/invoke/" + page, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify([channel, ...args]),
  });
  if (!response.ok) throw new Error("Desktop session disconnected");
  const { value, error } = await response.json();
  if (error) throw new Error(error);
  return value;
}
window.api = createDesktopApi({
  invoke,
  send: (...args) => {
    void invoke(...args).catch(console.error);
  },
  subscribe(channel, listener) {
    const notify = (event) => listener(event.detail);
    listeners.addEventListener(channel, notify);
    return () => listeners.removeEventListener(channel, notify);
  },
});

// WKWebView leaves Electron's draggable regions to the native host.
function dragRegion(target) {
  return (
    target.closest(".app-drag") &&
    !target.closest("button,input,select,textarea,a,.qtab,[role=button]")
  );
}
document.addEventListener("pointerdown", (event) => {
  if (event.button !== 0 || !dragRegion(event.target)) return;
  const { target, clientX, clientY } = event;
  const move = (e) =>
    window.nsh.postMessage(
      "move " +
        Math.round(e.screenX - clientX) +
        " " +
        Math.round(e.screenY - clientY),
    );
  target.setPointerCapture(event.pointerId);
  target.addEventListener("pointermove", move);
  target.addEventListener(
    "lostpointercapture",
    () => target.removeEventListener("pointermove", move),
    { once: true },
  );
});
document.addEventListener("dblclick", (e) => {
  if (dragRegion(e.target)) window.nsh.postMessage("zoom");
});
