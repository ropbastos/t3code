# Personal desktop workspace

This branch builds a custom frontend for the official T3 Code desktop app. Use the matching release tag for each installed version. Keep the bundled frontend available through **View → Restore Bundled Frontend**.

## Set up

1. Follow the [development setup](../../../docs/operations/00_development.md) and run `vp i --frozen-lockfile` from the repository root.
2. In `apps/web`, run `vp build`.
3. In T3 Code, save drafts and choose **View → Use Custom Frontend…**. Select the absolute path of `apps/web/dist` and confirm only if you trust the checkout.

Chat stays first in each thread. The tree button beside the tabs opens a resizable workspace explorer. Single-click to preview a file and double-click to keep it. Click Chat to return to the conversation. The desktop app remembers the explorer setting.

Thread details dock at full height on the right edge of the chat when the chat keeps its minimum width beside them, and the chat centers between the sidebar and the panel. Narrower windows show them as a popover.

Press Ctrl+Tab to return to the previous tab in the current thread. Hold Ctrl for a moment to see the list, then press Tab or Shift+Tab to move through it. Release Ctrl to switch or press Esc to cancel. The list follows recent use during this session and leaves the tab strip in place.

## TypeScript

If the helper already runs automatically with T3 Code, no setup is needed. Otherwise, double-click `TypeScript.command` on macOS or run `node apps/web/personal/types.mjs --t3-workspace` from the repository root. Leave the terminal open. Stop a manually started helper with Ctrl-C before rebuilding and relaunch after the build.

The helper trusts the authenticated desktop frontend to supply the local workspace folder for each lookup. New repositories, worktrees and plain folders work without a restart. Source files and definition targets must resolve inside that folder. To restrict a manual session, supply one or more trusted folder paths instead of `--t3-workspace`.

The helper uses the checkout's installed TypeScript server, reads local project configuration and listens only on loopback. It writes temporary connection details to the ignored build directory. Keep this directory private. Hover over an identifier for its type or use Command-click to open the first workspace definition in a file tab.

Only saved local TypeScript and TSX sources up to 4 MB are eligible. The displayed line must match disk. Diff navigation skips deleted lines and the old side of split diffs. Outside working-tree diffs it requires a matching Git blob ID, which some previews omit. Types always reflect the current project. Remote environments and definitions outside the workspace are excluded.

## Prepare an update

On macOS, run `apps/web/personal/update.zsh` from a clean checkout with an `upstream` remote pointing to the official repository. The script checks the installed beta version and prepares a separate checkout and branch when the release changes. It stops for conflicts or failed checks. It never switches the live frontend or pushes a branch. Review the candidate and select its build folder in T3 Code. Continue future updates from that checkout.
