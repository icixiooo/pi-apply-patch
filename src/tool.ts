import { readFileSync } from "node:fs";
import { defineTool } from "@earendil-works/pi-coding-agent";
import { Container, Text, type Component } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { executePatch, type PatchDetails } from "./execute.ts";
import {
  changeSections,
  pendingTitle,
  plainText,
  renderSections,
} from "./render.ts";

const grammar = readFileSync(
  new URL("./apply_patch.lark", import.meta.url),
  "utf8",
);

function textComponent(text: string, previous: Component | undefined) {
  const component = previous instanceof Text ? previous : new Text("", 0, 0);
  component.setText(text);
  return component;
}

// Pi maps the raw grammar payload to this single string for execute().
const parameters = Type.Object(
  { input: Type.String({ minLength: 1 }) },
  { additionalProperties: false },
);

export const applyPatchTool = defineTool<typeof parameters, PatchDetails>({
  name: "apply_patch",
  label: "apply_patch",
  description:
    "The `apply_patch` tool can be used to edit files. This is a FREEFORM tool, so do not wrap the patch in JSON.",
  promptSnippet: "Edit files using a patch",
  promptGuidelines: [
    "Use apply_patch for file edits instead of running it through bash.",
  ],
  parameters,
  constrainedSampling: { type: "grammar", variants: { openai_lark: grammar } },
  executionMode: "sequential",
  prepareLoadout() {
    return { hiddenDeclarations: ["edit", "write"] };
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: false,
  },
  execute(_id, { input }, signal, _onUpdate, ctx) {
    return executePatch(input, ctx.cwd, signal);
  },
  // Pi owns the background, padding, and expansion controls. Replace the
  // pending header with the result rather than appending a second title.
  renderCall(args, theme, context) {
    if (!context.isPartial) return new Container();
    const input = typeof args?.input === "string" ? args.input : "";
    return textComponent(
      pendingTitle(input, context.cwd, theme),
      context.lastComponent,
    );
  },
  renderResult({ content, details }, { isPartial }, theme, context) {
    const component =
      context.lastComponent instanceof Container
        ? context.lastComponent
        : new Container();
    component.clear();
    if (isPartial) return component;
    const changes = details?.exact === undefined ? [] : details.changes;
    const sections = changeSections(changes, theme, context);
    // An inexact report can omit files. Keep the CLI summary visible too.
    if (context.isError || !details?.exact || !changes.length) {
      const output = plainText(
        content
          .filter((c) => c.type === "text")
          .map((c) => c.text)
          .join("\n")
          .trimEnd(),
      );
      sections.unshift({
        header: context.isError
          ? theme.fg("toolTitle", theme.bold("Failed to apply patch"))
          : "",
        body: context.isError ? theme.fg("error", output) : output,
      });
    }
    return renderSections(component, sections, theme, context);
  },
});
