import { createContext } from "react";
import { FolderTree } from "lucide-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { useFilesystemReadAccess } from "~/state/filesystem";
import type { RightPanelSurface, FileTabMode } from "~/rightPanelStore";
import FileBrowserPanel from "./FileBrowserPanel";
import { FileExplorerPane } from "./FileExplorerPane";

type TreeSwitch = { open: boolean; toggle: () => void };
export const ExplorerContext = createContext(false);

export function ExplorerButton({ open, toggle }: TreeSwitch) {
  const gt = useGT();
  return (
    <button
      type="button"
      aria-label={open ? gt`Hide file explorer` : gt`Show file explorer`}
      aria-pressed={open}
      onClick={toggle}
      className="shrink-0 rounded-md p-1.5 text-muted-foreground hover:bg-accent aria-pressed:bg-accent aria-pressed:text-foreground [-webkit-app-region:no-drag]"
    >
      <FolderTree className="size-4" />
    </button>
  );
}

export function WorkspaceExplorer({
  surface,
  ...props
}: {
  environmentId: EnvironmentId;
  cwd: string;
  projectName: string;
  surface: RightPanelSurface | null;
  workspaceMutationId: string | null;
  onOpenFile: (path: string, mode?: FileTabMode) => void;
}) {
  const { canReadFiles } = useFilesystemReadAccess(props.environmentId, useMessages());
  if (!canReadFiles) return null;
  const file = surface?.kind === "file" && !surface.attachment ? surface : null;
  return (
    <FileExplorerPane resizable defaultWidth={224}>
      <FileBrowserPanel
        {...props}
        selectedPath={file?.relativePath ?? null}
        selectedPathRevealId={file?.revealRequestId ?? 0}
      />
    </FileExplorerPane>
  );
}
