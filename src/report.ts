import type { Readable } from "node:stream";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";

const reportSchema = Type.Object({
  exact: Type.Boolean(),
  changes: Type.Array(
    Type.Object({
      type: Type.Enum(["add", "delete", "update"]),
      path: Type.String(),
      move_path: Type.Optional(Type.String()),
      diff: Type.String(),
    }),
  ),
});

export type Report = Static<typeof reportSchema>;
export type Change = Report["changes"][number];

// Bound session data, not the patch. Keep draining fd 3 even if it is too large.
const MAX_REPORT_BYTES = 4 * 1024 * 1024;

export async function readReport(pipe: Readable): Promise<Report | undefined> {
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of pipe) {
      size += chunk.length;
      if (size <= MAX_REPORT_BYTES) chunks.push(chunk);
    }
    if (!size || size > MAX_REPORT_BYTES) return;
    const report: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (Value.Check(reportSchema, report)) return report;
  } catch {
    // This optional channel must not turn a committed edit into a failed one.
  }
}
