// Small drawing kit: every letter becomes a path, so the SVGs look the same with no font installed.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import opentype from "opentype.js";

const require = createRequire(import.meta.url);
const load = (name) => {
  const file = readFileSync(require.resolve(name));
  return opentype.parse(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
};
export const FONT = {
  sans: load("@fontsource/geist-sans/files/geist-sans-latin-600-normal.woff"),
  body: load("@fontsource/geist-sans/files/geist-sans-latin-400-normal.woff"),
  heavy: load("@fontsource/geist-sans/files/geist-sans-latin-800-normal.woff"),
  mono: load("@ibm/plex-mono/fonts/complete/woff/IBMPlexMono-Regular.woff"),
  bold: load("@ibm/plex-mono/fonts/complete/woff/IBMPlexMono-SemiBold.woff"),
};
export const C = { ink: "#111111", mute: "#666666", line: "#e2e2de", soft: "#f5f5f3", white: "#ffffff", blue: "#2F3E9E", plum: "#5B2D3F", red: "#E2382B", orange: "#F2702A" };

const n = (value) => Number(value.toFixed(2));
/** Letter by letter: opentype.js has no tracking, and its kerning is off for some fonts. */
function shape(string, { font = "mono", size = 14, track = 0 } = {}) {
  const face = FONT[font];
  const scale = size / face.unitsPerEm;
  const glyphs = [...string].map((char) => face.charToGlyph(char));
  let x = 0;
  const placed = glyphs.map((glyph, i) => {
    const at = x;
    x += glyph.advanceWidth * scale + track * size + (glyphs[i + 1] && font !== "mono" && font !== "bold" ? face.getKerningValue(glyph, glyphs[i + 1]) * scale : 0);
    return [glyph, at];
  });
  return { width: x - track * size, placed, size };
}
export const width = (string, style) => shape(string, style).width;
export function glyphPath(string, x, y, style = {}) {
  const { placed, size } = shape(string, style);
  return placed.map(([glyph, at]) => glyph.getPath(x + at, y, size).toPathData(1)).join("");
}
export function text(string, x, y, style = {}) {
  const w = shape(string, style).width;
  const left = style.align === "right" ? x - w : style.align === "center" ? x - w / 2 : x;
  return `<path fill="${style.fill ?? C.ink}" d="${glyphPath(string, left, y, style)}"/>`;
}
export const rect = (x, y, w, h, fill = C.white, stroke = null, sw = 1) =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${fill}"${stroke ? ` stroke="${stroke}" stroke-width="${sw}"` : ""}/>`;
export const line = (x1, y1, x2, y2, stroke = C.ink, extra = "") => `<path d="M${n(x1)} ${n(y1)}L${n(x2)} ${n(y2)}" stroke="${stroke}" fill="none"${extra}/>`;
export const stripe = (x, y, w, h = 8) => [C.blue, C.plum, C.red, C.orange].map((fill, i) => rect(x, y + (i * h) / 4, w, h / 4 - h / 28, fill)).join("");

/** A 1984 window: one-pixel border, hard shadow, six pinstripes, centred file name. */
export function win(x, y, w, h, name, body = "") {
  const label = { font: "mono", size: 12 };
  const gap = width(name, label) + 16;
  const lines = Array.from({ length: 6 }, (_, i) => line(x + 5, y + 6 + i * 2 + 0.5, x + w - 5, y + 6 + i * 2 + 0.5)).join("");
  return [
    rect(x + 2, y + 2, w, h, C.ink), rect(x + 0.5, y + 0.5, w - 1, h - 1, C.white, C.ink), lines,
    line(x, y + 22.5, x + w, y + 22.5), rect(x + 9, y + 5, 13, 13, C.white), rect(x + 10.5, y + 6.5, 10, 10, C.white, C.ink),
    rect(x + w / 2 - gap / 2, y + 3, gap, 17, C.white), text(name, x + w / 2, y + 15.5, { ...label, align: "center" }), body,
  ].join("");
}
export const svg = (w, h, body, label) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${label.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}" shape-rendering="geometricPrecision"><title>${label.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</title>${rect(0, 0, w, h)}${body}</svg>\n`;
