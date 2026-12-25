# pi-apply-patch

Give GPT models a native `apply_patch` tool in [Pi](https://pi.dev/). One Codex patch can create, edit, move, or delete multiple files. No Git repository is required.

![Pi previewing one patch across four files with inline diffs and per-file change counts](assets/preview.png)

Pi previews up to three terminal rows of changes per file. Press **Ctrl+O** to expand the diff and see surrounding context.

## Quick start

You need Node.js 22.19+, Pi (tested with 1.11.0), and a GPT model whose endpoint supports OpenAI custom tools with Lark grammars.

**Install `apply_patch` separately** and put it on your `PATH`. The sibling `apply-patch` project provides a CLI that supports inline diffs. Pi runs the executable without arguments and sends the UTF-8 patch over stdin. Shell aliases and functions do not work.

To try the extension for one session, run these commands from the project you want to edit:

```sh
command -v apply_patch
pi -e git:github.com/icixiooo/pi-apply-patch
```

On Windows, check the executable with `where.exe apply_patch.exe`.

To try it in a scratch directory, ask Pi:

> Use one patch to create `hello.ts` and `greeting.md`. Then use a second patch to change the greeting in both files.

## Install

Install from GitHub for all projects:

```sh
pi install git:github.com/icixiooo/pi-apply-patch
```

To uninstall, run `pi remove git:github.com/icixiooo/pi-apply-patch`. Add `--local` to either command to change only the current project.

You can also load a local checkout with `pi -e /path/to/pi-apply-patch` without a build or `npm install`. The npm package named `pi-apply-patch` is a different project.

## Tool behavior

- While `apply_patch` is active, Pi hides `edit` and `write` from the model without disabling them. Run `pi --exclude-tools apply_patch` to use your usual editors for one session.
- If Pi cannot find the executable at startup, it leaves the other editors alone. Fix `PATH` and restart Pi.
- **Seeing only a text summary?** Inline diffs require a CLI that supports `APPLY_PATCH_REPORT_FD=3`. The extension opens the pipe automatically. If the report is missing, invalid, or larger than 4 MiB, Pi shows the CLI output instead.
- The model receives CLI output, not the rendered diff. The extension truncates output at 2,000 lines or 50 KiB and saves the full text to a temporary file when possible. Pi may store diffs in session history, including deleted text.

## Custom providers

If your endpoint supports streamed OpenAI custom tools with Lark grammars but Pi sends JSON function calls, merge this into the model entry in `~/.pi/agent/models.json`:

```json
{
  "compat": {
    "supportsOpenAIGrammarTools": true
  }
}
```

## Safety

- **Check files before retrying.** A failed or cancelled patch can leave earlier edits on disk. Pi shows any changes the CLI reports.
- The CLI runs with your permissions and can edit files outside the project. Approval rules for `edit` and `write` do not automatically cover `apply_patch`.
- Pi runs calls in the same model response sequentially if one is `apply_patch`. Other sessions and processes can still edit the same files.

## Development

```sh
npm ci
npm run check
npm test
```

Tests run the `apply_patch` executable from `PATH` in temporary directories. They need no API key and skip report-specific integration tests on older CLIs.

## License

[MIT](LICENSE), except for the tool description and [Lark grammar](src/apply_patch.lark) from OpenAI Codex, which remain under Apache-2.0. See [NOTICE](NOTICE).
