import * as vscode from "vscode";
import {
  BridgeManagerCore,
  type BridgeHostAdapter,
  type BridgeManagerOptions,
} from "./bridgeManagerCore.js";

export {
  BridgeManagerCore,
  FatalBridgeSpawnError,
  LegacyBridgeCliError,
  VSCODE_PRODUCT,
  detectIsRayuRepo,
  engineSpawnEnv,
  legacyIsolatedEngineSpawnEnv,
  resolveApiSocketPath,
  resolveRayuBinary,
  resolveRayuBinaryWithSource,
  type BinarySource,
  type BridgeConfigInspection,
  type BridgeHostAdapter,
  type BridgeManagerOptions,
  type ResolveBinaryOptions,
  type ResolvedBinary,
} from "./bridgeManagerCore.js";

function createVscodeBridgeHostAdapter(): BridgeHostAdapter {
  return {
    getWorkspacePaths: () =>
      (vscode.workspace.workspaceFolders ?? []).map((f) => f.uri.fsPath),
    isWorkspaceTrusted: () => vscode.workspace.isTrusted === true,
    getConfig<T>(key: string, defaultValue?: T): T | undefined {
      const cfg = vscode.workspace.getConfiguration("rayucode");
      return defaultValue !== undefined
        ? cfg.get<T>(key, defaultValue)
        : cfg.get<T>(key);
    },
    inspectConfig<T>(key: string) {
      const cfg = vscode.workspace.getConfiguration("rayucode");
      const inspected = cfg.inspect<T>(key);
      if (!inspected) return undefined;
      return {
        globalValue: inspected.globalValue,
        workspaceValue: inspected.workspaceValue,
        workspaceFolderValue: inspected.workspaceFolderValue,
      };
    },
    onDidChangeConfiguration: (listener) =>
      vscode.workspace.onDidChangeConfiguration((event) =>
        listener((section) => event.affectsConfiguration(section)),
      ),
    createOutputChannel: (name) => vscode.window.createOutputChannel(name),
    withNotificationProgress:
      typeof vscode.window?.withProgress === "function"
        ? (title, task) => {
            void vscode.window.withProgress(
              {
                location: vscode.ProgressLocation.Notification,
                title,
                cancellable: false,
              },
              (progress) => task(progress),
            );
          }
        : undefined,
  };
}

export class BridgeManager
  extends BridgeManagerCore
  implements vscode.Disposable
{
  constructor(options: BridgeManagerOptions = {}) {
    super(createVscodeBridgeHostAdapter(), options);
  }
}
