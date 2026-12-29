import { IPC } from "../../src/shared/ipc";
import { settingsStore } from "../../src/main/store/settingsStore";
import { ipcMain, native } from "./desktop.mjs";

export function registerUpdatesIpc() {
  const state = () => ({
    available: __HAS_FEED__,
    automaticallyChecksForUpdates:
      __HAS_FEED__ && settingsStore.get().automaticUpdateChecks,
    phase: "idle",
    availableVersion: null,
    downloadProgress: null,
  });
  const check = (quiet) => {
    const { language } = settingsStore.get();
    return native("update", {
      quiet,
      locale: language === "system" ? undefined : language,
    });
  };
  if (__HAS_FEED__) {
    const automatic = () => {
      if (settingsStore.get().automaticUpdateChecks)
        void check(true).catch(console.error);
    };
    setTimeout(automatic, 30_000).unref();
    setInterval(automatic, 6 * 60 * 60 * 1000).unref();
  }
  ipcMain.handle(IPC.updatesGetState, state);
  ipcMain.handle(IPC.updatesSetAutomaticChecks, (_, enabled) => {
    if (__HAS_FEED__) settingsStore.update({ automaticUpdateChecks: enabled });
    return state();
  });
  ipcMain.handle(IPC.updatesCheck, () => __HAS_FEED__ && check(false));
  // The native NSH prompt owns progress, cancellation and install-on-quit.
  ipcMain.handle(IPC.updatesShowAvailable, () => false);
  ipcMain.handle(IPC.updatesCancelDownload, () => false);
}
