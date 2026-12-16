/**
 * Layout maths for the call tile grid.
 *
 * Kept away from the component because the interesting part is arithmetic, not
 * rendering: picking the column count that makes the tiles as large as possible
 * for a given container, rather than hardcoding breakpoints that only look
 * right for one or two participants.
 */

export interface VideoGridLayout {
  columns: number;
  rows: number;
  /** px, already fitted to `aspectRatio` */
  tileWidth: number;
  tileHeight: number;
}

export interface VideoGridOptions {
  /** number of tiles to place */
  count: number;
  /** container size in px */
  width: number;
  height: number;
  /** px between tiles, both axes */
  gap?: number;
  /** width / height of a tile's picture, defaults to 16:9 */
  aspectRatio?: number;
  /** px of each tile above its picture, for its title bar */
  header?: number;
}

const DEFAULT_GAP = 12;
const DEFAULT_ASPECT_RATIO = 16 / 9;

const EMPTY_LAYOUT: VideoGridLayout = { columns: 0, rows: 0, tileWidth: 0, tileHeight: 0 };

/**
 * Choose the column count that maximises tile area.
 *
 * Every column count from 1..count is tried rather than derived from a formula,
 * because the best answer depends on the container's own aspect ratio: four
 * people in a wide window want 4x1, but in a tall one 2x2. There are at most
 * `count` candidates and this only runs on resize, so the loop is cheaper than
 * getting the closed form subtly wrong.
 *
 * Returns zeroed dimensions when there is nothing to lay out or the container
 * has not been measured yet; callers should fall back to their own sizing until
 * a real measurement arrives.
 */
export function computeVideoGridLayout({
  count,
  width,
  height,
  gap = DEFAULT_GAP,
  aspectRatio = DEFAULT_ASPECT_RATIO,
  header = 0,
}: VideoGridOptions): VideoGridLayout {
  if (count <= 0 || width <= 0 || height <= 0 || aspectRatio <= 0) {
    return EMPTY_LAYOUT;
  }

  let best: VideoGridLayout = EMPTY_LAYOUT;
  let bestArea = 0;

  for (let columns = 1; columns <= count; columns++) {
    const rows = Math.ceil(count / columns);

    const availableWidth = width - gap * (columns - 1);
    const availableHeight = height - gap * (rows - 1);

    // more columns than the container can carry once gaps are taken out
    if (availableWidth <= 0 || availableHeight <= 0) continue;

    const cellWidth = availableWidth / columns;
    const cellHeight = availableHeight / rows;
    if (cellHeight <= header) continue;

    // letterbox the cell down to the tile aspect, so tiles keep their shape
    const tileWidth = Math.min(cellWidth, (cellHeight - header) * aspectRatio);
    const tileHeight = tileWidth / aspectRatio + header;

    const area = tileWidth * tileHeight;

    if (area > bestArea) {
      bestArea = area;
      best = { columns, rows, tileWidth, tileHeight };
    }
  }

  return best;
}

export interface TileRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where each tile goes, in the order the tiles were given: every tile the same
 * size, as large as fits, each row centred.
 *
 * Positions rather than a CSS grid, so the tiles keep one container and one
 * order however many are shown: a change moves a video or an activity's page
 * rather than mounting it again, which would restart it. Each tile keeps the
 * picture's shape, so the stage has no bands of empty cell around a stream.
 */
export function layoutTiles(options: VideoGridOptions): TileRect[] {
  const { count, width, height, gap = DEFAULT_GAP } = options;
  const { columns, rows, tileWidth, tileHeight } = computeVideoGridLayout(options);
  if (tileWidth <= 0) return [];
  const top = (height - (rows * tileHeight + (rows - 1) * gap)) / 2;
  return Array.from({ length: count }, (_, index) => {
    const row = Math.floor(index / columns);
    const inRow = Math.min(columns, count - row * columns);
    const left = (width - (inRow * tileWidth + (inRow - 1) * gap)) / 2;
    return {
      left: left + (index % columns) * (tileWidth + gap),
      top: top + row * (tileHeight + gap),
      width: tileWidth,
      height: tileHeight,
    };
  });
}
