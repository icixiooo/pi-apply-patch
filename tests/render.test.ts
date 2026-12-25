import assert from "node:assert/strict";
import { test } from "node:test";
import { stripVTControlCharacters as strip } from "node:util";
import {
  ToolExecutionComponent,
  initTheme,
} from "@earendil-works/pi-coding-agent";
import {
  KeybindingsManager,
  setKeybindings,
  type TUI,
  visibleWidth,
} from "@earendil-works/pi-tui";
import type { Change } from "../src/report.ts";
import { applyPatchTool } from "../src/tool.ts";

initTheme("dark");
setKeybindings(
  new KeybindingsManager({ "app.tools.expand": { defaultKeys: "ctrl+x" } }),
);

function createRow(input = "") {
  return new ToolExecutionComponent(
    "apply_patch",
    "test",
    { input },
    {},
    applyPatchTool,
    { requestRender() {} } as TUI,
    process.cwd(),
  );
}

function display(row: ToolExecutionComponent, width = 80) {
  const lines = row.render(width);
  assert.ok(lines.every((line) => visibleWidth(line) <= width));
  return lines
    .map((line) => strip(line).trimEnd())
    .join("\n")
    .trim();
}

function complete(row: ToolExecutionComponent, changes: Change[]) {
  row.updateResult({
    content: [{ type: "text", text: "Success. Updated the following files:" }],
    isError: false,
    details: { exact: true, changes },
  });
}

const edit: Change = {
  type: "update",
  path: "src/config.ts",
  diff: "@@ -1,3 +1,3 @@\n const config = {\n-  timeout: 3000,\n+  timeout: 5000,\n };\n",
};

test("pending titles count complete headers, not additions or context", () => {
  const input =
    "*** Begin Patch\r\n*** Update File: old name\r\n*** Move to: new";
  const row = createRow(input);
  assert.equal(display(row), "Editing old name");
  const update = `${input} name\r\n@@\r\n *** Delete File: context\r\n+*** Add File: literal\r\n`;
  row.updateArgs({ input: update });
  assert.equal(display(row), "Editing old name → new name");
  row.updateArgs({ input: `${update}*** Delete File: other\r\n` });
  assert.equal(display(row), "Editing 2 files");
});

test("single-file previews skip context even for a short diff", () => {
  const row = createRow("*** Begin Patch\n*** Update File: src/con");
  assert.equal(display(row), "Editing files…");
  row.updateArgs({
    input: "*** Begin Patch\n*** Update File: src/config.ts\n@@\n-",
  });
  assert.equal(display(row), "Editing src/config.ts");
  complete(row, [edit]);
  const text = display(row);
  assert.match(text, /^Edited src\/config.ts \(\+1 -1\)/);
  assert.doesNotMatch(text, /1 const config|3 };/);
  assert.match(text, /ctrl\+x to expand/);
  assert.match(text, /-2   timeout: 3000,/);
  assert.match(text, /\+2   timeout: 5000,/);
  assert.doesNotMatch(text, /Editing|Success|apply_patch/);
  row.setExpanded(true);
  const expanded = display(row);
  assert.match(expanded, /1 const config/);
  assert.match(expanded, /3 };/);
  assert.doesNotMatch(expanded, /to expand/);
});

test("each file gets three preview rows, even when a replacement crosses the limit", () => {
  const row = createRow();
  complete(row, [
    { ...edit, move_path: "src/configuration.ts" },
    {
      type: "update",
      path: "example.md",
      diff: "@@ -1,4 +1,5 @@\n-old\n+new\n context\n-before\n+after\n tail\n+more\n",
    },
  ]);
  const compact = display(row);
  assert.match(compact, /^Edited 2 files \(\+4 -3\)/);
  assert.match(compact, /└ src\/config.ts → src\/configuration.ts \(\+1 -1\)/);
  assert.match(compact, /example\.md \(\+3 -2\)/);
  assert.match(compact, /-3 before/);
  assert.doesNotMatch(compact, /context|\+3 after|\+5 more/);
  assert.equal(compact.match(/ctrl\+x to expand/g)?.length, 1);
  display(row, 22);
  row.setExpanded(true);
  const expanded = display(row);
  assert.match(expanded, /context/);
  assert.match(expanded, /\+3 after/);
  assert.match(expanded, /\+5 more/);
  assert.doesNotMatch(expanded, /to expand/);
  row.setExpanded(false);
  assert.equal(display(row), compact);
});

test("summaries, large previews and native error responses without details", () => {
  const row = createRow();
  complete(row, [
    {
      type: "add",
      path: "new.txt",
      diff: "test\n".repeat(12),
    },
  ]);
  const compact = display(row);
  assert.match(compact, /^Added new.txt \(\+12 -0\)/);
  assert.equal(compact.match(/test/g)?.length, 3);
  assert.match(compact, /ctrl\+x to expand/);
  row.setExpanded(true);
  assert.equal(display(row).match(/test/g)?.length, 12);
  row.setExpanded(false);
  row.updateResult({
    content: [{ type: "text", text: "D large.bin\n" }],
    isError: false,
    details: { changes: [] },
  });
  assert.equal(display(row), "D large.bin");
  row.updateResult({
    content: [{ type: "text", text: "\x1b[2JMissing context" }],
    isError: true,
  });
  assert.match(display(row), /^Failed to apply patch\s+Missing context/);
  assert.ok(!row.render(80).join("").includes("\x1b[2J"));
});

test("line wrapping consumes the preview budget and resizing restores the text", () => {
  const row = createRow();
  const long = "文件".repeat(20) + " end";
  complete(row, [{ type: "add", path: "a", diff: long + "\n" }]);
  const narrow = display(row, 24);
  assert.equal(narrow.split("\n").filter((s) => s.trim()).length, 5); // title, three rows, hint
  assert.doesNotMatch(narrow, /end/);
  assert.match(narrow, /ctrl\+x to expand/);
  const wide = display(row, 120);
  assert.match(wide, /end/);
  assert.doesNotMatch(wide, /to expand/);
  assert.equal(display(row, 24), narrow);
  row.setExpanded(true);
  assert.match(display(row, 24), /end/);
});

test("a wrapped first file never takes another file's three rows", () => {
  const row = createRow();
  complete(row, [
    { type: "add", path: "a", diff: "word ".repeat(80) + "\nnot shown\n" },
    { type: "delete", path: "b", diff: "one\ntwo\nthree\nfour\n" },
  ]);
  const text = display(row, 32);
  assert.equal(
    text.split("\n").filter((line) => line.includes("word")).length,
    3,
  );
  assert.match(text, /└ b \(\+0 -4\)\s+-1 one\s+-2 two\s+-3 three/);
  assert.doesNotMatch(text, /not shown|four/);
  row.setExpanded(true);
  assert.match(display(row, 32), /not shown[\s\S]*-4 four/);
});

test("diagnostics have a separate three-row preview alongside committed changes", () => {
  const row = createRow();
  row.updateResult({
    content: [{ type: "text", text: "first\nsecond\nthird\nfourth" }],
    isError: true,
    details: { exact: true, changes: [edit] },
  });
  const compact = display(row);
  assert.match(
    compact,
    /Failed to apply patch\s+first\s+second\s+third\s+Edited/,
  );
  assert.doesNotMatch(compact, /fourth/);
  row.setExpanded(true);
  assert.match(display(row), /fourth\s+Edited/);
});

test("unified hunks reset both counters, context uses new line numbers", () => {
  const row = createRow();
  complete(row, [
    {
      type: "update",
      path: "test.txt",
      diff: "@@ -1,2 +1,3 @@\n-old\r\n+new\r\n+extra\r\n after\r\n@@ -7 +8 @@\n--- old\n\\ No newline at end of file\n+++ new\n",
    },
  ]);
  row.setExpanded(true);
  const text = display(row);
  assert.match(text, /^Edited test.txt \(\+3 -2\)/);
  assert.match(text, /3 after\s+\.\.\.\s+-7 -- old\s+\+8 \+\+ new/);
  assert.doesNotMatch(text, /@@|No newline/);
  complete(row, [
    { type: "update", path: "empty", diff: "@@ -0,0 +1 @@\n+first\n" },
  ]);
  assert.match(display(row), /\+1 first/);
});

test("literal file lines are not patch syntax, and an empty move needs no body", () => {
  const row = createRow();
  complete(row, [
    { type: "delete", path: "old", diff: "@@ -1 +1 @@\r\n\r\n+literal" },
  ]);
  assert.match(
    display(row),
    /^Deleted old \(\+0 -3\)\s+-1 @@ -1 \+1 @@\s+-2\s+-3 \+literal/,
  );
  complete(row, [{ type: "update", path: "a", move_path: "b", diff: "" }]);
  assert.equal(display(row), "Edited a → b (+0 -0)");
});

test("partial reports never hide CLI diagnostics or unreported files", () => {
  const row = createRow();
  for (const isError of [false, true]) {
    row.updateResult({
      isError,
      content: [{ type: "text", text: "D binary" }],
      details: { exact: false, changes: [edit] },
    });
    assert.match(display(row), /D binary[\s\S]*Edited src\/config.ts/);
  }
});
