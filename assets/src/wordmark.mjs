import { C, glyphPath, width } from "./draw.mjs";

// The second half is cut into four bands with white gaps, like the "Studio" in the Lowcodr Studio logo.
const BANDS = [[C.blue, -0.3, 0.4], [C.plum, 0.432, 0.535], [C.red, 0.567, 0.67], [C.orange, 0.702, 1.4]];
const SKEW = 9;

/** `byrote`, with its baseline at y. Returns the markup and its width. */
export function wordmark(x, y, size, id = "w") {
  const left = { font: "sans", size, track: -0.045 };
  const right = { font: "heavy", size, track: -0.035 };
  const start = x + width("by", left) - size * 0.03;
  // Cut across the x-height, where the letters are; the blue band also takes the top of the t.
  const top = y - size * 0.8;
  const bands = BANDS.map(([fill, from, to], i) => `<clipPath id="${id}${i}"><rect x="${start - size}" y="${(top + from * size).toFixed(2)}" width="${size * 6}" height="${((to - from) * size).toFixed(2)}"/></clipPath><g clip-path="url(#${id}${i})"><path fill="${fill}" transform="translate(${(Math.tan((SKEW * Math.PI) / 180) * y).toFixed(2)} 0) skewX(-${SKEW})" d="${glyphPath("rote", start, y, right)}"/></g>`).join("");
  return { markup: `<path fill="${C.ink}" d="${glyphPath("by", x, y, left)}"/>${bands}`, width: start - x + width("rote", right) + size * 0.06 };
}
