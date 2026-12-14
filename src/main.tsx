import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import AppErrorBoundary from "./components/AppErrorBoundary";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { open } from "@tauri-apps/plugin-dialog";

const isTauriRuntime = '__TAURI_INTERNALS__' in window;

// Show the native window now that React is ready to paint. Keeping the browser
// preview path valid makes UI iteration and visual regression checks much faster.
if (isTauriRuntime) {
  void getCurrentWindow().show().catch(error => console.error("Could not show window:", error));
}

// BRIDGE: Route all legacy Electron calls directly to the REAL Rust Backend
// and provide a minimal event/listener surface so existing React code keeps working.
type LegacyListener = (...args: any[]) => void;

const legacyListenerRegistry = new Map<
  string,
  Map<LegacyListener, Promise<() => void>>
>();

function legacyReceive(channel: string, func: LegacyListener) {
  // Replace existing listener for the same (channel, func)
  legacyRemoveListener(channel, func);

  const unlistenPromise = listen(channel, (event) => {
    // Electron-style handlers expect the payload directly
    func((event as any).payload);
  })
    .then((unlisten) => () => unlisten())
    .catch((err) => {
      console.error(`[TAURI EVENT ERROR] listen(${channel}) failed:`, err);
      return () => {};
    });

  let chanMap = legacyListenerRegistry.get(channel);
  if (!chanMap) {
    chanMap = new Map();
    legacyListenerRegistry.set(channel, chanMap);
  }
  chanMap.set(func, unlistenPromise);
}

function legacyRemoveListener(channel: string, func: LegacyListener) {
  const chanMap = legacyListenerRegistry.get(channel);
  const unlistenPromise = chanMap?.get(func);
  if (!chanMap || !unlistenPromise) return;

  chanMap.delete(func);
  unlistenPromise.then((unlisten) => unlisten());

  if (chanMap.size === 0) legacyListenerRegistry.delete(channel);
}

function legacyRemoveAllListeners(channel: string) {
  const chanMap = legacyListenerRegistry.get(channel);
  if (!chanMap) return;

  for (const unlistenPromise of chanMap.values()) {
    unlistenPromise.then((unlisten) => unlisten());
  }

  legacyListenerRegistry.delete(channel);
}

window.electron = {
  invoke: async (channel: string, ...args: any[]) => {
    try {
      if (!isTauriRuntime) {
        if (
          channel === "getMissingDependencies" ||
          channel === "checkDependencies" ||
          channel === "detectGpus" ||
          channel === "selectFiles"
        ) return [];
        if (channel === "getTargetFormats") return [];
        if (channel === "getFileSize") return 0;
        if (channel === "initializeOutputDirectories") return null;
        return { success: false, error: "Native backend unavailable in browser preview" };
      }
      if (channel === "getMissingDependencies")
        return await invoke("get_missing_dependencies");
      if (channel === "checkDependencies")
        return await invoke("check_dependencies");
      if (channel === "detectGpus") return await invoke("detect_gpus");
      if (channel === "getTargetFormats")
        return await invoke("get_target_formats", { ext: args[0] });
      if (channel === "startConversion")
        return await invoke("start_conversion", { payload: args[0] });
      if (channel === "cancelConversion")
        return await invoke("cancel_conversion", { taskId: args[0] });
      if (channel === "downloadDependency")
        return await invoke("download_dependency", { depName: args[0] });
      if (channel === "deleteAllDependencies")
        return await invoke("delete_all_dependencies");
      if (channel === "runSelfTest")
        return await invoke("run_self_test");
      if (channel === "initializeOutputDirectories")
        return await invoke("initialize_output_directories");
      if (channel === "openDefaultFileManager")
        return await invoke("open_default_file_manager");
      if (channel === "selectFiles") {
        const selected = await open({
          directory: false,
          multiple: true,
        });
        if (!selected) return [];
        return Array.isArray(selected) ? selected : [selected];
      }
      if (channel === "getFileSize")
        return await invoke("get_file_size", { path: args[0] });
      if (channel === "selectFolder") {
        const selected = await open({
          directory: true,
          multiple: false,
        });
        return selected || null;
      }
      if (channel === "saveSilent")
        return await invoke("save_silent", { payload: args[0] });
      if (channel === "readMetadata")
        return await invoke("read_metadata", { path: args[0] });
      if (channel === "writeMetadata")
        return await invoke("write_metadata", { filePath: args[0].filePath, metadata: args[0].metadata });

      console.log(`[UNMAPPED IPC] ${channel}`, args);
      return { success: false, error: `Unsupported action: ${channel}` };
    } catch (error) {
      console.error(`[TAURI IPC ERROR] ${channel}:`, error);
      // Return empty arrays to prevent mapping crashes
      if (
        channel === "getMissingDependencies" ||
        channel === "checkDependencies" ||
        channel === "detectGpus"
      )
        return [];
      return { success: false, error };
    }
  },
  send: (channel: string, ...args: any[]) => {
    if (channel === "toMain") {
      const data = args[0];
      if (data?.type === "setZoom") {
        const scale = Math.max(0.5, Math.min(2, Number(data.scale) || 1));
        if (isTauriRuntime) {
          void getCurrentWebview().setZoom(scale).catch((error) => {
            console.error("[TAURI ZOOM ERROR]", error);
          });
        }
        return;
      }
      if (data?.type === "openFile") {
        invoke("show_item_in_folder", { path: data.path });
        return;
      }
    }
    console.log(`[UNMAPPED SEND] ${channel}`, args);
  },

  on: (channel: string, func: LegacyListener) => {
    legacyReceive(channel, func);
    return () => legacyRemoveListener(channel, func);
  },
  receive: legacyReceive,
  removeListener: legacyRemoveListener,
  removeAllListeners: legacyRemoveAllListeners,

  getPathForFile: (file: any) => file.path || file.name,
  showItemInFolder: () => {},
} as any;

// WebKit can carry a keyboard focus ring into a dialog opened by a click.
// Track input before the handler moves focus, including in React portals.
window.addEventListener("pointerdown", () => {
  document.documentElement.setAttribute("data-pointer-focus", "");
}, true);
window.addEventListener("keydown", (event) => {
  if (["Tab", "Enter", " ", "Escape", "Home", "End"].includes(event.key) ||
      event.key.startsWith("Arrow")) {
    document.documentElement.removeAttribute("data-pointer-focus");
  }
}, true);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AppErrorBoundary><App /></AppErrorBoundary>
  </StrictMode>,
);
