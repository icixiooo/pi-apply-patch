import { accessSync, constants, statSync } from "node:fs";
import { delimiter, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { applyPatchTool } from "./tool.ts";

function available(cwd: string) {
  const name = process.platform === "win32" ? "apply_patch.exe" : "apply_patch";
  return (process.env.PATH ?? "").split(delimiter).some((dir) => {
    const file = resolve(cwd, dir, name);
    try {
      accessSync(file, constants.X_OK);
      return statSync(file).isFile();
    } catch {
      return false;
    }
  });
}

export default function applyPatch(pi: ExtensionAPI) {
  pi.registerTool(applyPatchTool);

  pi.on("session_start", (_event, ctx) => {
    if (available(ctx.cwd)) return;
    if (ctx.hasUI && pi.getActiveTools().includes(applyPatchTool.name))
      ctx.ui.notify("apply_patch not found on PATH.", "warning");
    // Withdraw only our tool, even if a saved branch later activates it.
    pi.registerTool({ ...applyPatchTool, exposure: "hidden" });
  });
}
