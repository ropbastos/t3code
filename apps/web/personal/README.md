# Personal desktop workspace

This branch builds a custom frontend for the official T3 Code desktop app. Use the matching release tag for each installed version. Keep the bundled frontend available through **View → Restore Bundled Frontend**.

## Design intent

The layout is tuned for one 14-inch laptop screen: every column goes to the chat or the open file, never to empty margins or chrome. Resolve merge conflicts toward these rules and keep every upstream change that does not break one:

- Chat and every surface (files, diffs, pull requests, browser) share one full-width tab strip. Chat is always the first tab. Opening a surface replaces the chat at full width instead of splitting the window.
- The workspace explorer sits below the tab strip on the right, so the strip keeps the full width.
- Ctrl+Tab moves between the current thread's tabs in recent-use order. Keep T3's thread shortcuts off Ctrl+Tab.
- Thread details dock at full height on the chat's right edge, beside the header too, with one continuous border. The panel ends the canvas: the chat centers in what is left of it, with the same space on both sides and no extra gap beside the panel.
- The chat timeline uses the native overlay scrollbar, which shows only while scrolling.
- TypeScript hover and Command-click work in file tabs and diffs without setup. Read [TypeScript](#typescript) for its rules.
- Outside workspace mode, keep the stock layout.

## Set up

1. Follow the [development setup](../../../docs/operations/00_development.md) and run `vp i --frozen-lockfile` from the repository root.
2. In `apps/web`, run `vp build`.
3. In T3 Code, save drafts and choose **View → Use Custom Frontend…**. Select the absolute path of `apps/web/dist` and confirm only if you trust the checkout.

Chat stays first in each thread. The tree button beside the tabs opens a resizable workspace explorer. Single-click to preview a file and double-click to keep it. Click Chat to return to the conversation. The desktop app remembers the explorer setting.

Thread details dock at full height on the right edge of the chat when the chat keeps its minimum width beside them, and the chat centers between the sidebar and the panel. Narrower windows show them as a popover.

Press Ctrl+Tab to return to the previous tab in the current thread. Hold Ctrl for a moment to see the list, then press Tab or Shift+Tab to move through it. Release Ctrl to switch or press Esc to cancel. The list follows recent use during this session and leaves the tab strip in place.

## TypeScript

Hover over an identifier for its type or use Command-click to open the first workspace definition in a file tab. There is nothing to install or start: the frontend runs its TypeScript helper with Node in a hidden T3 terminal that belongs to no thread. Node must be on the PATH of your T3 terminal shell.

Each chat's workspace uses the TypeScript its own checkout installs. The workspace's `js/ts.tsdk.path` or `typescript.tsdk` setting in `.vscode/settings.json` wins, as in VS Code. TypeScript 7 and tsrs run as language servers, started from their native binary when it is installed. Older versions run `tsserver`. A workspace without TypeScript reports that on Command-click.

A short moment after you open a chat, the helper starts that workspace's TypeScript and loads up to two projects: the project of the open file, then the project with the most of the chat's changed files. Other projects load on first hover. The changed files are the working tree's changes and the commits since the default branch. The current and previous chat workspaces stay loaded. Others stop two minutes after you leave them. Quick chat switches only load the chat you stop at.

The helper listens only on loopback and requires a random token that it prints to its hidden terminal. It trusts the desktop frontend to supply the local workspace folder for each lookup. Source files and definition targets must resolve inside that folder. Remote environments are excluded.

Only saved local TypeScript and TSX sources up to 4 MB are eligible. The displayed line must match disk. Diff navigation skips deleted lines and the old side of split diffs. Outside working-tree diffs it requires a matching Git blob ID, which some previews omit. Types always reflect the current project.

## Prepare an update

On macOS, run `apps/web/personal/update.zsh` from a clean checkout with an `upstream` remote pointing to the official repository. The script checks the installed beta version and prepares a separate checkout and branch when the release changes. It stops for conflicts or failed checks. It never switches the live frontend or pushes a branch. Review the candidate and select its build folder in T3 Code. Continue future updates from that checkout.
