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
  ipcMain.handle(IPC.updatesGetState, state);
  ipcMain.handle(IPC.updatesSetAutomaticChecks, (_, enabled) => {
    if (__HAS_FEED__) settingsStore.update({ automaticUpdateChecks: enabled });
    return state();
  });
  ipcMain.handle(
    IPC.updatesCheck,
    () => __HAS_FEED__ && native("update", { quiet: false }),
  );
  ipcMain.handle(IPC.updatesShowAvailable, () => false);
  ipcMain.handle(IPC.updatesCancelDownload, () => false);
}
