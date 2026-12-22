/** Tab title: the open chat, or the product name on every other screen. */
export function editorPanelTitle(chatTitle?: string | null): string {
  return chatTitle?.trim() || "RayuCode";
}

/**
 * Column for showing an open panel again. It stays where the user dragged it;
 * only an explicit "Open Beside" moves it.
 */
export function revealColumn<T>(
  current: T | undefined,
  requested: T | undefined,
  moveExisting = false,
): T | undefined {
  return moveExisting ? (requested ?? current) : (current ?? requested);
}

/**
 * Lock a group that holds nothing but the new panel, so files open next to the
 * chat instead of over it. A group the user already works in is left alone.
 */
export function shouldLockGroup(
  openedBeside: boolean,
  tabsInGroup: number,
): boolean {
  return openedBeside && tabsInGroup === 1;
}
