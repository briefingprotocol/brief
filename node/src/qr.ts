// The pairing link drawn as a QR code for a terminal. Encoding is the `qr` package's (byte mode);
// drawing is ours: two modules a character, with half blocks, so the code is half as tall as it is
// wide in characters and as small as a terminal can show it.
import encodeQR from "qr";

// ISO/IEC 18004's quiet zone. On a dark theme the terminal around the code is dark, so this light
// border is all the quiet zone a scanner gets.
export const QUIET_ZONE = 4;
// What a terminal too short for the full quiet zone gets instead: two rows fewer, which is what lets
// the ordinary code fit a 26-row window. Phone scanners read it.
export const NARROW_QUIET_ZONE = 2;

// Dark modules on light, whatever the theme: a dark theme's default colours would draw the code
// inverted, which many scanners can't read. 256-colour black and white, which themes rarely remap,
// unlike the 16 basic colours. Each line is reset so the background never runs on past the code.
const COLOURS = "\x1b[38;5;16;48;5;231m";
const RESET = "\x1b[0m";

// Most to least error correction: the first that fits the smallest version is taken.
const LEVELS = ["high", "quartile", "medium", "low"] as const;

/**
 * The code's modules, quiet zone included, `true` for dark. The version is the smallest that holds
 * the text at the lowest error correction, so the code is as small as it can be; then the error
 * correction is raised as far as that version allows, which costs nothing in size.
 */
export function qrModules(text: string, quietZone = QUIET_ZONE): boolean[][] {
  const smallest = encodeQR(text, "raw", { ecc: "low", encoding: "byte", border: quietZone });
  const version = (smallest.length - 2 * quietZone - 17) / 4;
  for (const ecc of LEVELS) {
    try {
      return encodeQR(text, "raw", { ecc, encoding: "byte", version, border: quietZone });
    } catch {
      // That level does not fit this version.
    }
  }
  return smallest;
}

/** The code as terminal lines: each character is two modules, one above the other. */
export function drawQr(text: string, quietZone = QUIET_ZONE): string[] {
  const modules = qrModules(text, quietZone);
  const lines: string[] = [];
  for (let y = 0; y < modules.length; y += 2) {
    // The last row of an odd height pairs with a light one: more quiet zone.
    const top = modules[y];
    const bottom = modules[y + 1];
    const characters = top.map((dark, x) => {
      const below = bottom?.[x] ?? false;
      return dark && below ? "█" : dark ? "▀" : below ? "▄" : " ";
    });
    lines.push(COLOURS + characters.join("") + RESET);
  }
  return lines;
}

/** The columns and lines the code of a link this long takes. Its size follows from the length alone. */
export function qrSize(linkLength: number, quietZone = QUIET_ZONE): { columns: number; lines: number } {
  const modules = qrModules("x".repeat(linkLength), quietZone).length;
  return { columns: modules, lines: Math.ceil(modules / 2) };
}
