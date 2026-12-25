import { spawn } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";
import { text } from "node:stream/consumers";
import {
  type AgentToolResult,
  truncateHead,
} from "@earendil-works/pi-coding-agent";
import { readReport, type Change } from "./report.ts";

export interface PatchDetails {
  exact?: boolean;
  changes: Change[];
  fullOutputPath?: string;
}

async function runPatch(input: string, cwd: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const child = spawn("apply_patch", [], {
    cwd,
    signal,
    windowsHide: true,
    env: { ...process.env, APPLY_PATCH_REPORT_FD: "3" },
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  // Wait for close even on cancellation. Prefer CLI diagnostics over a
  // broken stdin pipe when the process exits early.
  let failure: Error | undefined;
  child.on("error", (error) => {
    failure = error;
  });
  child.stdin!.on("error", (error) => {
    failure ??= error;
  });
  const closed = new Promise<number | string>((resolve) => {
    child.on("close", (code, killedBy) => resolve(code ?? killedBy ?? 1));
  });
  const streams = Promise.all([
    closed,
    text(child.stdout!),
    text(child.stderr!),
    readReport(child.stdio[3] as Readable),
  ]);
  child.stdin!.end(input, "utf8");
  const [exit, stdout, stderr, report] = await streams;
  if (signal?.aborted)
    return { isError: true, output: "Patch cancelled.", report };
  if (failure && !stderr) throw failure;
  const output =
    exit === 0 ? stdout : stderr || stdout || `apply_patch exited with ${exit}`;
  return { isError: exit !== 0, output, report };
}

async function limitOutput(
  output: string,
  details: PatchDetails,
): Promise<string> {
  const truncated = truncateHead(output);
  if (!truncated.truncated) return output;
  try {
    const directory = await mkdtemp(join(tmpdir(), "pi-apply-patch-"));
    const path = join(directory, "output.txt");
    await writeFile(path, output, "utf8");
    details.fullOutputPath = path;
    return `${truncated.content}\n[Output truncated. Full output saved to ${path}]`;
  } catch {
    return `${truncated.content}\n[Output truncated. Could not save the full output.]`;
  }
}

export async function executePatch(
  input: string,
  cwd: string,
  signal?: AbortSignal,
): Promise<AgentToolResult<PatchDetails>> {
  const { isError, output, report } = await runPatch(input, cwd, signal);
  const details: PatchDetails = report ?? { changes: [] };
  let message = output;
  if (isError && report?.changes.length) {
    const paths = report.changes.map(({ path, move_path }) =>
      move_path ? `${path} → ${move_path}` : path,
    );
    message = `Already changed: ${paths.join(", ")}\n${message}`;
  }
  if (isError && report?.exact === false)
    message = `Change report incomplete.\n${message}`;
  const limited = await limitOutput(message, details);
  return { content: [{ type: "text", text: limited }], details, isError };
}
