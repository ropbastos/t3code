import { ChevronRight, MessageSquare } from "lucide-react";
import { useGT } from "gt-react";
import { type ReactNode, useEffectEvent, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";

import { LRUCache } from "~/lib/lruCache";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { cn } from "~/lib/utils";
import type { RightPanelSurface } from "~/rightPanelStore";

// Chat has no surface ID. Remember only IDs so leaving a thread releases its content.
type TabId = string | null;
const recentTabs = new LRUCache<readonly TabId[]>(128, 1024 * 1024);
const SHOW_DELAY_MS = 150;

interface Selection {
  order: readonly TabId[];
  index: number;
}

export function WorkspaceTabSwitcher({
  scope,
  activeId,
  surfaces,
  blockingLayers,
  onSelect,
  renderSurface,
}: {
  scope: string;
  activeId: TabId;
  surfaces: readonly RightPanelSurface[];
  blockingLayers: string;
  onSelect: (surface: RightPanelSurface | null) => void;
  renderSurface: (surface: RightPanelSurface) => ReactNode;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const [visible, setVisible] = useState<Selection | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Record committed activations from all sources, including file navigation and tab clicks.
  useLayoutEffect(() => {
    const open = new Set<TabId>([null, ...surfaces.map((surface) => surface.id)]);
    const previous = recentTabs.get(scope) ?? [];
    const order = [...new Set([activeId, ...previous.filter((id) => open.has(id)), ...open])];
    recentTabs.set(
      scope,
      order,
      order.reduce<number>((size, id) => size + 8 + (id?.length ?? 0) * 2, 0),
    );
  }, [scope, activeId, surfaces]);

  const commit = useEffectEvent((id: TabId) => {
    if (id === null) return onSelect(null);
    const surface = surfaces.find((item) => item.id === id);
    if (surface) onSelect(surface);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A Ctrl hold belongs to one active tab in one window. Dispose all keyboard state on navigation.
  useLayoutEffect(() => {
    let pending: Selection | null = null;
    let timer: number | undefined;
    const cancel = () => {
      if (!pending) return;
      view.clearTimeout(timer);
      timer = undefined;
      pending = null;
      setVisible(null);
    };
    const blocked = () => view.document.querySelector(blockingLayers) !== null;
    const down = (event: KeyboardEvent) => {
      if (pending && !["Tab", "Shift", "Control"].includes(event.key)) {
        cancel();
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      if (
        event.key !== "Tab" ||
        !event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.isComposing ||
        event.defaultPrevented ||
        blocked()
      )
        return;

      const order = pending?.order ?? recentTabs.get(scope);
      if (!order || order.length < 2) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      const index =
        ((pending?.index ?? 0) + (event.shiftKey ? -1 : 1) + order.length) % order.length;
      if (!pending) {
        timer = view.setTimeout(() => {
          timer = undefined;
          setVisible(pending);
        }, SHOW_DELAY_MS);
      }
      pending = { order, index };
      if (timer === undefined) setVisible(pending);
    };
    const up = (event: KeyboardEvent) => {
      if (event.key !== "Control" || !pending) return;
      const id = pending.order[pending.index];
      cancel();
      if (id !== undefined && id !== activeId && !blocked()) commit(id);
    };
    view.addEventListener("keydown", down, true);
    view.addEventListener("keyup", up, true);
    view.addEventListener("blur", cancel);
    view.addEventListener("pointerdown", cancel, true);
    return () => {
      view.removeEventListener("keydown", down, true);
      view.removeEventListener("keyup", up, true);
      view.removeEventListener("blur", cancel);
      view.removeEventListener("pointerdown", cancel, true);
      cancel();
    };
  }, [scope, activeId, view, blockingLayers]);

  if (!visible) return null;
  const byId = new Map<string, RightPanelSurface>(surfaces.map((surface) => [surface.id, surface]));
  return createPortal(
    <div className="pointer-events-none fixed inset-0 z-[150] flex items-center justify-center">
      <div
        data-workspace-switcher=""
        className="max-h-[55vh] w-[min(28rem,90vw)] overflow-y-auto rounded-xl border bg-popover p-1.5 text-sm text-popover-foreground shadow-xl"
      >
        {visible.order.map((id, index) => {
          const surface = id === null ? null : byId.get(id);
          if (surface === undefined) return null;
          const selected = index === visible.index;
          return (
            <div
              key={id ?? "chat"}
              aria-current={selected}
              role={selected ? "status" : undefined}
              ref={selected ? (row) => row?.scrollIntoView({ block: "nearest" }) : undefined}
              className={cn(
                "flex h-9 items-center gap-2.5 rounded-lg px-2",
                selected && "bg-primary/12 text-foreground ring-1 ring-inset ring-primary/20",
              )}
            >
              <ChevronRight
                className={cn("size-3.5 shrink-0 text-primary", !selected && "invisible")}
              />
              {surface ? (
                renderSurface(surface)
              ) : (
                <>
                  <MessageSquare className="size-3.5 shrink-0" />
                  {gt`Chat`}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>,
    view.document.body,
  );
}
