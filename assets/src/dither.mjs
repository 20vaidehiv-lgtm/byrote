// Turns a photograph into 1-bit black and white, the way a 1984 screen had to.
// Usage: node assets/src/dither.mjs in.png out.png [--width 415] [--scale 2] [--contrast 1.25] [--white 236]
//
// Atkinson's filter: it passes on three quarters of the error, so whites stay clean and blacks stay solid.
// The picture is dithered small and enlarged by a whole number, so each dot stays a sharp square.
import { parseArgs } from "node:util";
import sharp from "sharp";

export async function dither(input, { width = 415, scale = 2, contrast = 1.25, white = 236 } = {}) {
  const { data, info } = await sharp(input).flatten({ background: "#ffffff" }).resize({ width }).sharpen({ sigma: 0.8 }).greyscale().raw().toBuffer({ resolveWithObject: true });
  const { width: w, height: h, channels } = info;
  // Anything nearly white becomes white: the background must not grow dots.
  const tone = Float32Array.from({ length: w * h }, (_, i) => {
    const value = data[i * channels];
    return value >= white ? 255 : Math.min(255, Math.max(0, (value - 128) * contrast + 128));
  });
  const out = Buffer.alloc(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      out[i] = tone[i] < 128 ? 0 : 255;
      const share = (tone[i] - out[i]) / 8;
      for (const [dx, dy] of [[1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [0, 2]]) {
        if (x + dx >= 0 && x + dx < w && y + dy < h) tone[i + dy * w + dx] += share;
      }
    }
  }
  return sharp(out, { raw: { width: w, height: h, channels: 1 } }).resize({ width: w * scale, kernel: "nearest" }).png({ palette: true, colours: 2, compressionLevel: 9 }).toBuffer();
}

if (process.argv[1] === import.meta.filename) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { width: { type: "string" }, scale: { type: "string" }, contrast: { type: "string" }, white: { type: "string" } } });
  const [from, to] = positionals;
  if (!from || !to) throw new Error("usage: node assets/src/dither.mjs in.png out.png [--width 415] [--scale 2]");
  const options = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, Number(value)]));
  await sharp(await dither(from, options)).toFile(to);
}
