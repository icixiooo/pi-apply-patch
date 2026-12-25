import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  DEFAULT_MAX_LINES,
  type KeybindingHints,
  type Theme,
  renderDiff,
  truncateLine,
  truncateToVisualLines,
} from "@earendil-works/pi-coding-agent";
import {
  Container,
  Spacer,
  Text,
  getCapabilities,
  hyperlink,
  replaceControlCharacters,
  stripTerminalSequences,
} from "@earendil-works/pi-tui";
import type { Change } from "./report.ts";

const PREVIEW_LINES = 3;
const DIFF_INDENT = 4;

type Target = Pick<Change, "path" | "move_path">;

function fileLabel(target: Target, cwd: string, theme: Theme) {
  function link(path: string) {
    const label = theme.fg("accent", replaceControlCharacters(path));
    return getCapabilities().hyperlinks
      ? hyperlink(label, pathToFileURL(resolve(cwd, path)).href)
      : label;
  }
  return target.move_path
    ? `${link(target.path)} → ${link(target.move_path)}`
    : link(target.path);
}

function title(verb: string, theme: Theme) {
  return theme.fg("toolTitle", theme.bold(verb));
}

export function pendingTitle(input: string, cwd: string, theme: Theme) {
  // Only show paths once the model has finished streaming their headers.
  const headers =
    /^\*\*\* (?:Add|Update|Delete) File: (.+)\r?\n(?:\*\*\* Move to: (.+)\r?\n)?/gm;
  const files = Array.from(input.matchAll(headers), ([, path, move]) => ({
    path: path!.trimEnd(),
    ...(move && { move_path: move.trimEnd() }),
  }));
  const label =
    files.length === 1
      ? fileLabel(files[0]!, cwd, theme)
      : files.length
        ? `${files.length} files`
        : "files…";
  return `${title("Editing", theme)} ${label}`;
}

// Keep line breaks and tabs, but never replay terminal controls from a file or CLI.
export function plainText(text: string) {
  return stripTerminalSequences(text).replace(
    /[\x00-\x08\x0b-\x1f\x7f-\x9f]/g,
    "",
  );
}

// Pi's renderDiff takes numbered lines, not unified hunk headers. Adds and
// deletes are literal file text, even if a line happens to look like a hunk.
function formatDiff(file: Change, expanded: boolean) {
  const { type, diff } = file;
  const rows: { sign: string; number: number; content: string }[] = [];
  let oldLine = 1,
    newLine = 1;
  let added = 0,
    removed = 0,
    hidden = false;
  const limit = expanded ? DEFAULT_MAX_LINES : PREVIEW_LINES;
  // Count the whole change, but never highlight the whole file for a preview.
  function push(sign: string, number: number, content: string) {
    if (rows.length >= limit || (!expanded && sign === " ")) {
      hidden = true;
      return;
    }
    rows.push({ sign, number, content });
  }

  const literal = type === "add" ? "+" : type === "delete" ? "-" : undefined;
  const raw = diff.split(/\r?\n/);
  if (raw.at(-1) === "") raw.pop();
  let inHunk = false;
  for (const line of raw) {
    const sign = literal ?? line[0];
    if (sign === "@") {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
      if (!hunk) continue;
      if (inHunk) push(" ", 0, "...");
      inHunk = true;
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      continue;
    }
    if (!literal && !inHunk) continue;
    const content = literal ? line : line.slice(1);
    if (sign === "+") {
      added++;
      push(sign, newLine++, content);
    } else if (sign === "-") {
      removed++;
      push(sign, oldLine++, content);
    } else if (sign === " ") {
      oldLine++;
      push(sign, newLine++, content);
    }
  }
  const width = String(Math.max(oldLine, newLine) - 1).length;
  const numbered = rows.map(({ sign, number, content }) => {
    const line = String(number || "").padStart(width);
    const { text } = truncateLine(plainText(content), 8192);
    return `${sign}${line} ${text}`;
  });
  const body = numbered.length
    ? renderDiff(numbered.join("\n"), { filePath: file.move_path ?? file.path })
    : "";
  return { added, removed, body, hidden };
}

interface Section {
  header: string;
  body: string;
  hidden?: boolean;
}

export function changeSections(
  changes: Change[],
  theme: Theme,
  context: { cwd: string; expanded: boolean },
): Section[] {
  function counts(added: number, removed: number) {
    return ` (${theme.fg("toolDiffAdded", `+${added}`)} ${theme.fg("toolDiffRemoved", `-${removed}`)})`;
  }
  const multi = changes.length > 1;
  let added = 0,
    removed = 0;
  const sections = changes.map((file) => {
    const view = formatDiff(file, context.expanded);
    added += view.added;
    removed += view.removed;
    const verb = { add: "Added", delete: "Deleted", update: "Edited" }[
      file.type
    ];
    const prefix = multi ? theme.fg("dim", "  └") : title(verb, theme);
    const header = `${prefix} ${fileLabel(file, context.cwd, theme)}${counts(view.added, view.removed)}`;
    return { header, body: view.body, hidden: view.hidden };
  });
  if (multi) {
    const files = new Set(changes.map(({ path }) => path)).size;
    const label = `${files} file${files === 1 ? "" : "s"}`;
    const heading = `${title("Edited", theme)} ${label}${counts(added, removed)}`;
    sections[0]!.header = `${heading}\n${sections[0]!.header}`;
  }
  return sections;
}

export function renderSections(
  component: Container,
  sections: Section[],
  theme: Theme,
  context: KeybindingHints & { expanded: boolean },
) {
  if (context.expanded) {
    for (const { header, body, hidden } of sections) {
      if (component.children.length) component.addChild(new Spacer(1));
      if (header) component.addChild(new Text(header, 0, 0));
      if (body) component.addChild(new Text(body, header ? DIFF_INDENT : 0, 0));
      if (hidden)
        component.addChild(
          new Text(theme.fg("muted", "… output truncated"), 0, 0),
        );
    }
    return component;
  }
  // Only the compact view depends on the width left by Pi's tool box.
  const hint = context.keyText("app.tools.expand")
    ? context.keyHint("app.tools.expand", "to expand")
    : theme.fg("muted", "…");
  let cache: { width: number; lines: string[] } | undefined;
  component.addChild({
    invalidate() {
      cache = undefined;
    },
    render(width) {
      if (cache?.width === width) return cache.lines;
      const lines: string[] = [];
      let more = false;
      for (const { header, body, hidden } of sections) {
        if (lines.length) lines.push("");
        if (header) lines.push(...new Text(header, 0, 0).render(width));
        const preview = truncateToVisualLines(
          body,
          PREVIEW_LINES,
          width,
          header ? DIFF_INDENT : 0,
          "start",
        );
        lines.push(...preview.visualLines);
        if (hidden || preview.skippedCount) more = true;
      }
      if (more) lines.push(...new Text(hint, 0, 0).render(width));
      cache = { width, lines };
      return lines;
    },
  });
  return component;
}
