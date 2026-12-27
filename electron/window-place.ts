export interface Rect {
  x: number
  y: number
  width: number
  height: number
}

const STEP = 28

/**
 * A new window opens a little below and to the right of the one it comes from,
 * so that both can be seen. At the edge of the screen it starts at the top left.
 */
export function placeBeside(from: Rect, workArea: Rect): Rect {
  const width = Math.min(from.width, workArea.width)
  const height = Math.min(from.height, workArea.height)
  const fits = (at: number, size: number, start: number, room: number) =>
    at >= start && at + size <= start + room
  const x = from.x + STEP
  const y = from.y + STEP
  return {
    x: fits(x, width, workArea.x, workArea.width) ? x : workArea.x,
    y: fits(y, height, workArea.y, workArea.height) ? y : workArea.y,
    width,
    height,
  }
}
