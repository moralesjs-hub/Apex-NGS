/** Where the button is, as a share of the free space: 0 is left or top, 1 is right or bottom. So it is inside the window at every size. */
export interface Place { x: number; y: number }

const KEY = "apex-ngs.blitz-button";
export const START: Place = { x: 1, y: 1 };
const within = (share: number) => Math.min(1, Math.max(0, share));

interface Box { left: number; top: number; width: number; height: number }

/** The place of a button whose top left corner is dragged to a point. A corner outside of the area counts as its edge. */
export const placeAt = (left: number, top: number, button: Pick<Box, "width" | "height">, area: Box): Place => ({
  x: within((left - area.left) / Math.max(1, area.width - button.width)),
  y: within((top - area.top) / Math.max(1, area.height - button.height)),
});

/** At the nearer side, where it covers the least. */
export const snapped = ({ x, y }: Place): Place => ({ x: Math.round(x), y });

/** Where an arrow key moves it, or null for another key. */
export function moved({ x, y }: Place, key: string): Place | null {
  if (key === "ArrowLeft") return { x: 0, y };
  if (key === "ArrowRight") return { x: 1, y };
  if (key === "ArrowUp") return { x, y: within(y - 0.1) };
  if (key === "ArrowDown") return { x, y: within(y + 0.1) };
  return null;
}

export function loadPlace(): Place {
  try {
    const saved = JSON.parse(window.localStorage.getItem(KEY) ?? "null") as Partial<Place> | null;
    if (saved && (saved.x === 0 || saved.x === 1) && typeof saved.y === "number" && saved.y >= 0 && saved.y <= 1) return { x: saved.x, y: saved.y };
  } catch {
    // Starts at its usual place.
  }
  return START;
}

export function savePlace(place: Place) {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(place));
  } catch {
    // It stays there until the page is closed.
  }
}
