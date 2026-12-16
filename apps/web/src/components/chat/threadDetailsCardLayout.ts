import type { PreviewMiniPlayerFrame } from "../preview/previewMiniPlayerLayout";

export const THREAD_DETAILS_CARD_GAP = 12;

export function resolveThreadDetailsCardDensity(
  height: number,
  content: { full: number; compact: number },
) {
  if (content.full === 0 || content.full <= height) return "full";
  if (content.compact === 0 || content.compact <= height) return "compact";
  return "essential";
}

export function resolveThreadDetailsCardLayout({
  container,
  narrowestWidth = container.width,
  width,
  lane,
  frame,
  overlapsDetailsCard = false,
  topInset = 0,
}: {
  container: { width: number; height: number };
  // While a panel animates the container, the card fits only if it fits at both ends.
  narrowestWidth?: number;
  /** The measured --thread-details-panel-width, which scales with the interface font size. */
  width: number;
  lane: { padding: number; minChatWidth: number };
  frame: PreviewMiniPlayerFrame | null;
  overlapsDetailsCard?: boolean;
  topInset?: number;
}) {
  // Docked to the canvas edge at full height, with the chat lane's padding on both sides of the chat.
  const x = container.width - width;
  // The transition ends are sampled once, so a resize mid-animation can leave them
  // wider than the container is now.
  const fitWidth = Math.min(narrowestWidth, container.width);
  const chatRoom = fitWidth - width - lane.padding * 2;
  if (chatRoom <= 0 || chatRoom < lane.minChatWidth) return null;
  const y = topInset;
  const height =
    overlapsDetailsCard && frame && frame.x + frame.width > x && frame.x < x + width
      ? Math.min(container.height - y, frame.y - y - THREAD_DETAILS_CARD_GAP)
      : container.height - y;
  if (height < 160) return null;
  return { x, right: 0, width, y, height };
}
