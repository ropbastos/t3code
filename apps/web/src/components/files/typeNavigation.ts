import { useEffect } from "react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { useRightPanelStore, type RightPanelSurface } from "~/rightPanelStore";
import { focusTypes, isTypesHelperError, typesRequest } from "./typesHelper";

// Warm the chat's workspace once the switch has settled, off the path of the switch itself.
const FOCUS_DELAY_MS = 600;

type Position = {
  path: string;
  line: number;
  offset: number;
  text: string;
  oid?: string | undefined;
};

export function sourcePosition(
  event: MouseEvent,
  file?: string,
  pathNodes = event.composedPath(),
): Position | null {
  const row = pathNodes.find(
    (node): node is HTMLElement => node instanceof HTMLElement && node.hasAttribute("data-line"),
  );
  if (
    !row?.isConnected ||
    row.dataset.lineType === "change-deletion" ||
    row.closest("[data-deletions]")
  )
    return null;
  const root = row.getRootNode();
  if (!(root instanceof ShadowRoot)) return null;
  const header = root.host.querySelector<HTMLElement>("[data-current-path]");
  const path = file ?? header?.dataset.currentPath;
  if (!path || !/\.[cm]?tsx?$/i.test(path)) return null;
  const doc = row.ownerDocument;
  const caret = doc.caretPositionFromPoint(event.clientX, event.clientY, { shadowRoots: [root] });
  if (!caret || !row.contains(caret.offsetNode)) return null;
  const range = doc.createRange();
  range.selectNodeContents(row);
  range.setEnd(caret.offsetNode, caret.offset);
  const text = row.textContent.replace(/[\r\n]+$/, "");
  const index = range.toString().length;
  const word = /[\p{ID_Continue}$]/u;
  const offset = word.test(text.charAt(index)) ? index + 1 : index;
  if (!word.test(text.charAt(offset - 1))) return null;
  return { path, line: Number(row.dataset.line), offset, text, oid: header?.dataset.currentOid };
}

type LookupResult = { info?: string; path?: string; line?: number; error?: string } | null;

function lookup(
  environmentId: EnvironmentId,
  cwd: string,
  position: Position,
  action: "definition" | "hover",
  signal: AbortSignal,
) {
  return typesRequest(
    environmentId,
    cwd,
    "/lookup",
    { ...position, cwd, action },
    signal,
  ) as Promise<LookupResult>;
}

export function useTypeNavigation(
  host: HTMLElement | null,
  thread: ScopedThreadRef,
  cwd: string | undefined,
  surface: RightPanelSurface | null,
) {
  const file = surface?.kind === "file" && !surface.attachment ? surface.relativePath : undefined;
  const kind = surface?.kind;
  const environmentId = thread.environmentId;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Tell the local helper which workspace to keep warm after a chat switch settles.
  useEffect(() => {
    if (!cwd) return;
    const timer = setTimeout(() => focusTypes(environmentId, cwd, file), FOCUS_DELAY_MS);
    return () => clearTimeout(timer);
  }, [environmentId, cwd, file]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to the active workspace’s shadow DOM and cancel pending lookups when it changes.
  useEffect(() => {
    if (!host || !cwd || (!file && kind !== "diff" && kind !== "pull-request")) return;
    const doc = host.ownerDocument;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let tip: HTMLElement | undefined;
    let hover: AbortController | undefined;
    let jump: AbortController | undefined;
    const dismiss = () => {
      clearTimeout(timer);
      hover?.abort();
      tip?.remove();
    };
    const show = (event: MouseEvent, info: string) => {
      tip?.remove();
      tip = doc.createElement("pre");
      tip.className =
        "fixed z-[999] pointer-events-none max-w-[min(42rem,90vw)] max-h-[40vh] overflow-hidden rounded-md border bg-popover p-3 font-mono text-xs whitespace-pre-wrap break-words text-popover-foreground shadow-lg";
      tip.textContent = info;
      doc.body.append(tip);
      tip.style.left =
        Math.max(
          4,
          Math.min(event.clientX, doc.documentElement.clientWidth - tip.offsetWidth - 8),
        ) + "px";
      tip.style.top =
        (event.clientY + tip.offsetHeight + 24 < doc.documentElement.clientHeight
          ? event.clientY + 18
          : Math.max(4, event.clientY - tip.offsetHeight - 8)) + "px";
    };
    const move = (event: MouseEvent) => {
      dismiss();
      if (event.buttons) return;
      const path = event.composedPath();
      timer = setTimeout(() => {
        const position = sourcePosition(event, file, path);
        if (!position) return;
        hover = new AbortController();
        const signal = hover.signal;
        void lookup(environmentId, cwd, position, "hover", signal)
          .then((result) => {
            if (!signal.aborted && result?.info) show(event, result.info);
          })
          .catch(() => {
            /* The local service is optional. */
          });
      }, 320);
    };
    const click = (event: MouseEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.button !== 0) return;
      const position = sourcePosition(event, file);
      if (!position) return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      jump?.abort();
      jump = new AbortController();
      const signal = jump.signal;
      void lookup(environmentId, cwd, position, "definition", signal)
        .then((result) => {
          if (signal.aborted) return;
          if (result?.path && result.line)
            useRightPanelStore.getState().openFile(thread, result.path, result.line, "kept");
          else show(event, result?.error ?? "No workspace definition for this version.");
        })
        .catch((error: unknown) => {
          if (!signal.aborted)
            show(
              event,
              isTypesHelperError(error) ? error.message : "The TypeScript helper did not answer.",
            );
        });
    };
    host.addEventListener("mousemove", move);
    host.addEventListener("mouseleave", dismiss);
    host.addEventListener("click", click, true);
    host.addEventListener("keydown", dismiss, true);
    host.addEventListener("wheel", dismiss, true);
    return () => {
      dismiss();
      jump?.abort();
      host.removeEventListener("mousemove", move);
      host.removeEventListener("mouseleave", dismiss);
      host.removeEventListener("click", click, true);
      host.removeEventListener("keydown", dismiss, true);
      host.removeEventListener("wheel", dismiss, true);
    };
  }, [host, thread, environmentId, cwd, kind, file]);
}
