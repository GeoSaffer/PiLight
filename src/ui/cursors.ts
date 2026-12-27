// PiLight's own mouse pointers, outlined in white so they show on light and dark work areas alike.

const pointer = (size: number, hot: number, width: number, shapes: string) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" fill="none" stroke-linecap="round" stroke-linejoin="round"><g stroke="#fff" stroke-width="${width + 2}">${shapes}</g><g stroke="#000" stroke-width="${width}">${shapes}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hot} ${hot}, crosshair`;
};

/** Drawing and node editing. The system's crosshair can be white on a white work area on Windows (issue 89). */
export const CROSS_CURSOR = pointer(25, 12, 1, '<path d="M12.5 2v21M2 12.5h21"/>');

/** Scissors: open blades, the click point just inside the V in front of the pivot */
export const SCISSORS_CURSOR = pointer(24, 9, 1.6, '<path d="M2 7.5L16.6 14.1M7.5 2l6.6 14.6"/><circle cx="19.4" cy="15.3" r="2.8"/><circle cx="15.3" cy="19.4" r="2.8"/>');

/** Over a side's middle handle: a double arrow for resizing, and beside it two half arrows passing each other for
 *  skewing, so it's plain there are two things to do (the user, 2026-12-27). `across`: the left and right sides, the
 *  same turned 90°. */
export function sideCursor(across: boolean) {
  const d = "M1.5 4.5v15M-1.5 7.5l3-3 3 3M-1.5 16.5l3 3 3-3M8 10.2h16l-4-3.5M24 13.8H8l4 3.5";
  const lines = (color: string, width: number) => `<path d="${d}" stroke="${color}" stroke-width="${width}"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="-5 -4 32 32" fill="none" stroke-linecap="round" stroke-linejoin="round"><g${across ? ' transform="rotate(90 11 12)"' : ""}>${lines("#fff", 5)}${lines("#111", 2.1)}</g></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 9 9, ${across ? "ew-resize" : "ns-resize"}`;
}
export const SIDE_CURSORS = [sideCursor(false), sideCursor(true)];
