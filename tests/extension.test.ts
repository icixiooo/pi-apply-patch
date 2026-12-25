import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import {
  createAgentSession,
  DefaultResourceLoader,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import extension from "../index.ts";
import { applyPatchTool } from "../src/tool.ts";

async function start(t: TestContext, tools?: string[]) {
  const cwd = await mkdtemp(join(tmpdir(), "pi-patch-session-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const options = {
    cwd,
    agentDir: join(cwd, "agent"),
    settingsManager: SettingsManager.inMemory(),
  };
  const resourceLoader = new DefaultResourceLoader({
    ...options,
    noExtensions: true,
    extensionFactories: [extension],
  });
  await resourceLoader.reload();
  const { session } = await createAgentSession({
    ...options,
    ...(tools && { tools }),
    resourceLoader,
    sessionManager: SessionManager.inMemory(cwd),
  });
  t.after(() => session.dispose());
  await session.bindExtensions({});
  return session;
}

test("apply_patch hides editor declarations without deactivating the editors", async (t) => {
  const session = await start(t);
  const active = session.getActiveToolNames();
  assert.ok(active.includes("edit") && active.includes("write"));
  assert.match(session.systemPrompt, /^- apply_patch:/m);
  assert.doesNotMatch(session.systemPrompt, /^- (edit|write):/m);

  session.setActiveToolsByName(active.filter((name) => name !== "apply_patch"));
  assert.match(session.systemPrompt, /^- edit:/m);
  assert.match(session.systemPrompt, /^- write:/m);
  session.setActiveToolsByName(active);
  assert.doesNotMatch(session.systemPrompt, /^- (edit|write):/m);
});

test("Pi schedules apply_patch sequentially without changing other tools", async (t) => {
  const session = await start(t);
  const tools = session.agent.state.tools;
  assert.equal(
    tools.find((t) => t.name === "apply_patch")?.executionMode,
    "sequential",
  );
  assert.notEqual(
    tools.find((t) => t.name === "read")?.executionMode,
    "sequential",
  );
  assert.equal(session.agent.toolExecution, "parallel");
});

test("an explicit tool list without apply_patch is unchanged", async (t) => {
  const tools = ["read", "edit", "write"];
  const session = await start(t, tools);
  assert.deepEqual(session.getActiveToolNames(), tools);
  assert.match(session.systemPrompt, /^- edit:/m);
});

test("a missing CLI withdraws only apply_patch, even after loadout changes", async (t) => {
  const previous = process.env.PATH;
  try {
    process.env.PATH = "/nonexistent";
    const session = await start(t);
    const editors = ["read", "bash", "edit", "write"];
    assert.deepEqual(session.getActiveToolNames(), editors);
    session.setActiveToolsByName([...editors, "apply_patch"]);
    assert.deepEqual(session.getActiveToolNames(), editors);
    assert.match(session.systemPrompt, /^- write:/m);
  } finally {
    process.env.PATH = previous;
  }
});

test("apply_patch uses the Codex freeform description and Lark grammar", () => {
  assert.equal(
    applyPatchTool.description,
    "The `apply_patch` tool can be used to edit files. This is a FREEFORM tool, so do not wrap the patch in JSON.",
  );
  const { parameters, constrainedSampling } = applyPatchTool;
  assert.deepEqual(parameters.required, ["input"]);
  assert.equal(parameters.properties.input.type, "string");
  assert.ok(constrainedSampling && constrainedSampling.type === "grammar");
  assert.match(
    constrainedSampling.variants.openai_lark!,
    /^start: begin_patch hunk\+ end_patch/,
  );
});
