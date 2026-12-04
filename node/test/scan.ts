// Reads a pairing code back from what brief pair drew, as a camera would see it on a screen, with an
// independent decoder (jsQR): for test/qr.test.ts, and test/cli.test.ts's runs in a terminal.
import assert from "node:assert/strict";
import jsqr from "jsqr";

// A CommonJS package: TypeScript sees its exports object, Node gives the function, which carries itself as `default`.
const jsQR = jsqr.default;

export const COLOURS = "\x1b[38;5;16;48;5;231m";
export const RESET = "\x1b[0m";

/** The drawn lines back into modules, two rows a character: `true` is dark. */
export function modulesOf(lines: string[]): boolean[][] {
  const rows: boolean[][] = [];
  for (const line of lines) {
    assert.ok(line.startsWith(COLOURS) && line.endsWith(RESET), "every line sets dark on light and resets");
    const characters = [...line.slice(COLOURS.length, -RESET.length)];
    rows.push(characters.map((c) => c === "█" || c === "▀"));
    rows.push(characters.map((c) => c === "█" || c === "▄"));
  }
  return rows;
}

/** Decodes drawn lines: each module a square of pixels, black on white. */
export function scan(lines: string[]): { data: string; bytes: number[] } | null {
  const modules = modulesOf(lines);
  const scale = 6;
  const width = modules[0].length * scale;
  const height = modules.length * scale;
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = modules[Math.floor(y / scale)][Math.floor(x / scale)] ? 0 : 255;
      pixels.set([value, value, value, 255], (y * width + x) * 4);
    }
  }
  const read = jsQR(pixels, width, height, { inversionAttempts: "dontInvert" });
  return read && { data: read.data, bytes: read.binaryData };
}

/**
 * The code's lines in what a terminal was sent. A write the terminal took in parts can repeat the
 * carriage return it adds before a line feed, which shows the same, so any number of them end a line.
 */
export function drawnLines(output: string): string[] {
  return output.split(/\r*\n/).filter((line) => line.startsWith(COLOURS));
}

/** The code's lines once all of it has been written, undefined before. It is square: as many lines as half its width. */
export function completeCode(output: string): string[] | undefined {
  const lines = drawnLines(output);
  const last = lines.at(-1);
  if (!last?.endsWith(RESET)) return undefined;
  return lines.length === Math.ceil(widthOf(lines[0]) / 2) ? lines : undefined;
}

// Columns a line takes: escape sequences take none, and everything brief pair prints is one column a code point.
function widthOf(line: string): number {
  return [...line.replace(/\x1b\[[0-9;]*m/g, "")].length;
}

/**
 * What a terminal `columns` by `rows` shows of plain line output once it has all been written: the
 * last `rows` rows, the cursor's included, with any line wider than the terminal wrapped onto more
 * rows. A line exactly as wide as the terminal takes one row, as terminals defer the wrap. Rows that
 * have scrolled away are not there, as they would not be on the screen.
 */
export function screen(output: string, columns: number, rows: number): string[] {
  const shown: string[] = [];
  for (const line of output.replace(/\r/g, "").split("\n")) {
    const width = widthOf(line);
    if (width <= columns) {
      shown.push(line);
      continue;
    }
    // Only text wraps, never the code, so a wrapped line can be cut by code points.
    const characters = [...line];
    for (let i = 0; i < characters.length; i += columns) shown.push(characters.slice(i, i + columns).join(""));
  }
  return shown.slice(-rows);
}
