import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import { executePatch } from "../src/execute.ts";
import { readReport } from "../src/report.ts";

async function workspace(t: TestContext) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-patch-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return cwd;
}

function patch(...lines: string[]) {
  return ["*** Begin Patch", ...lines, "*** End Patch"].join("\n");
}

// Probe independently of the extension so a broken consumer can't look like a legacy CLI.
const hasReport = !!spawnSync("apply_patch", [], {
  input: patch(),
  env: { ...process.env, APPLY_PATCH_REPORT_FD: "3" },
  stdio: ["pipe", "pipe", "pipe", "pipe"],
}).output[3]?.length;

test("uses cwd and literal stdin for a mixed, non-Git, UTF-8 patch", async (t) => {
  const cwd = await workspace(t);
  await writeFile(join(cwd, "old.txt"), "before\r\nold\r\nafter\r\n");
  await writeFile(join(cwd, "obsolete"), "remove me\n");
  const literal = 'Meet at the café. $(touch BAD) `touch ALSO_BAD` "$HOME" \\n';
  const result = await executePatch(
    patch(
      "*** Update File: old.txt",
      "*** Move to: sub/renamed.txt",
      "@@",
      " before",
      "-old",
      "+new",
      " after",
      "*** Delete File: obsolete",
      "*** Add File: draft notes.txt",
      `+${literal}`,
    ),
    cwd,
  );
  assert.equal(result.isError, false);
  assert.deepEqual(result.content, [
    {
      type: "text",
      text: "Success. Updated the following files:\nA draft notes.txt\nM sub/renamed.txt\nD obsolete\n",
    },
  ]);
  assert.deepEqual((await readdir(cwd)).sort(), ["draft notes.txt", "sub"]);
  assert.equal(
    await readFile(join(cwd, "draft notes.txt"), "utf8"),
    `${literal}\n`,
  );
  assert.equal(
    await readFile(join(cwd, "sub/renamed.txt"), "utf8"),
    "before\r\nnew\r\nafter\r\n",
  );
  if (!hasReport) return assert.deepEqual(result.details, { changes: [] });
  assert.deepEqual(result.details, {
    exact: true,
    changes: [
      {
        type: "update",
        path: "old.txt",
        move_path: "sub/renamed.txt",
        diff: "@@ -1,3 +1,3 @@\n before\r\n-old\r\n+new\r\n after\r\n",
      },
      { type: "delete", path: "obsolete", diff: "remove me\n" },
      { type: "add", path: "draft notes.txt", diff: `${literal}\n` },
    ],
  });
});

test("failed patch reports only changes already made; syntax errors change nothing", async (t) => {
  const cwd = await workspace(t);
  await writeFile(join(cwd, "b"), "old\n");
  const add = "*** Add File: a";
  const badPatch = patch(add, "+hello", "*** Invalid");
  const invalid = await executePatch(badPatch, cwd);
  const { stderr } = spawnSync("apply_patch", [], {
    cwd,
    input: badPatch,
    encoding: "utf8",
  });
  assert.equal(invalid.isError, true);
  assert.deepEqual(invalid.content, [{ type: "text", text: stderr }]);
  assert.deepEqual(invalid.details.changes, []);
  assert.deepEqual(await readdir(cwd), ["b"]);
  const result = await executePatch(
    patch(
      add,
      "+hello",
      "*** Update File: b",
      "@@",
      "-wrong",
      "+x",
      "*** Delete File: a-future-file",
    ),
    cwd,
  );
  assert.equal(result.isError, true);
  assert.deepEqual(
    result.details.changes.map((c) => c.path),
    hasReport ? ["a"] : [],
  );
  const content = result.content[0];
  assert.ok(content?.type === "text");
  assert.match(
    content.text,
    hasReport
      ? /^Already changed: a\nFailed to find expected lines/
      : /^Failed to find expected lines/,
  );
  assert.equal(await readFile(join(cwd, "a"), "utf8"), "hello\n");
  assert.equal(await readFile(join(cwd, "b"), "utf8"), "old\n");
});

test("a missing move source does not expose the untouched destination in details", async (t) => {
  const cwd = await workspace(t);
  await writeFile(join(cwd, "dest"), "untouched\n");
  const result = await executePatch(
    patch("*** Update File: missing", "*** Move to: dest", "@@", "-x", "+y"),
    cwd,
  );
  assert.equal(result.isError, true);
  assert.deepEqual(result.details.changes, []);
});

test(
  "reports overwrites and repeated paths in commit order",
  { skip: !hasReport },
  async (t) => {
    const cwd = await workspace(t);
    await writeFile(join(cwd, "a"), "old\n");
    const result = await executePatch(
      patch("*** Add File: a", "+first", "*** Add File: a", "+last"),
      cwd,
    );
    assert.deepEqual(result.details, {
      exact: true,
      changes: [
        { type: "update", path: "a", diff: "@@ -1 +1 @@\n-old\n+first\n" },
        { type: "update", path: "a", diff: "@@ -1 +1 @@\n-first\n+last\n" },
      ],
    });
  },
);

test(
  "inexact reports keep known changes without claiming to cover binary files",
  { skip: !hasReport },
  async (t) => {
    const cwd = await workspace(t);
    await writeFile(join(cwd, "binary"), Buffer.from([255]));
    const result = await executePatch(
      patch(
        "*** Delete File: binary",
        "*** Add File: a",
        "+ok",
        "*** Delete File: missing",
      ),
      cwd,
    );
    assert.equal(result.isError, true);
    assert.deepEqual(result.details, {
      exact: false,
      changes: [{ type: "add", path: "a", diff: "ok\n" }],
    });
    assert.ok(result.content[0]?.type === "text");
    assert.match(
      result.content[0].text,
      /^Change report incomplete\.\nAlready changed: a\nFailed to delete file/,
    );
  },
);

test(
  "patches and UTF-8 reports larger than the pipe buffer do not block",
  { timeout: 10000 },
  async (t) => {
    const cwd = await workspace(t);
    const long = "你好".repeat(200000);
    const { details, isError } = await executePatch(
      patch("*** Add File: large", `+${long}`),
      cwd,
    );
    assert.equal(isError, false);
    if (hasReport) assert.equal(details.changes[0]?.diff, `${long}\n`);
    assert.equal(
      (await readFile(join(cwd, "large"))).length,
      Buffer.byteLength(long) + 1,
    );
  },
);

test("report decoding preserves UTF-8 across chunks", async () => {
  const report = {
    exact: true,
    changes: [{ type: "add", path: "文", diff: "hello\n" }],
  };
  const bytes = Buffer.from(JSON.stringify(report));
  const split = bytes.indexOf("文") + 1;
  const pipe = Readable.from([bytes.subarray(0, split), bytes.subarray(split)]);
  assert.deepEqual(await readReport(pipe), report);
});

test("missing, broken, malformed and oversized reports are optional", async () => {
  for (const data of [
    "",
    "{",
    "null",
    '{"exact":true,"changes":[{"type":"add"}]}',
    JSON.stringify({
      exact: true,
      changes: [
        { type: "add", path: "large", diff: "x".repeat(4 * 1024 * 1024) },
      ],
    }),
  ]) {
    assert.equal(
      await readReport(Readable.from([Buffer.from(data)])),
      undefined,
    );
  }
  const broken = new Readable({
    read() {
      this.destroy(new Error("pipe closed"));
    },
  });
  assert.equal(await readReport(broken), undefined);
});

test("long diagnostics are truncated with the full output retained", async (t) => {
  const cwd = await workspace(t);
  await writeFile(join(cwd, "b"), "abc\n");
  const line = "a".repeat(60000);
  const result = await executePatch(
    patch("*** Update File: b", "@@", `-${line}`, "+x"),
    cwd,
  );
  assert.equal(result.isError, true);
  const path = result.details.fullOutputPath;
  assert.ok(path);
  t.after(() => rm(join(path, ".."), { recursive: true, force: true }));
  assert.ok(
    result.content[0]?.type === "text" && result.content[0].text.includes(path),
  );
  assert.ok((await readFile(path, "utf8")).includes(line));
});

test(
  "cancellation terminates a running CLI and waits for it to exit",
  { skip: process.platform === "win32", timeout: 5000 },
  async (t) => {
    const cwd = await workspace(t);
    await writeFile(
      join(cwd, "apply_patch"),
      "#!/bin/sh\ntrap 'echo stopped > stopped; exit 1' TERM\necho ready > ready\nwhile :; do sleep 0.05; done\n",
      { mode: 0o755 },
    );
    const previous = process.env.PATH;
    process.env.PATH = `${cwd}:${previous}`;
    const controller = new AbortController();
    try {
      const pending = executePatch(
        patch("*** Add File: x", "+hi"),
        cwd,
        controller.signal,
      );
      for (let i = 0; i < 100 && !(await readdir(cwd)).includes("ready"); i++)
        await new Promise((resolve) => setTimeout(resolve, 10));
      controller.abort();
      const result = await pending;
      assert.equal(result.isError, true);
      assert.deepEqual(result.content, [
        { type: "text", text: "Patch cancelled." },
      ]);
      assert.equal(await readFile(join(cwd, "stopped"), "utf8"), "stopped\n");
    } finally {
      controller.abort();
      process.env.PATH = previous;
    }
  },
);

test("an already cancelled tool never starts a patch", async (t) => {
  const cwd = await workspace(t);
  await assert.rejects(
    executePatch(patch("*** Add File: x", "+hi"), cwd, AbortSignal.abort()),
    { name: "AbortError" },
  );
  assert.deepEqual(await readdir(cwd), []);
});
