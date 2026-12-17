// Puts the recorded frames in a window, shortens the waits, and writes demo.gif, demo.webm and demo.mp4.
// Nothing on the screen is edited. Frames where only the clock moves are thinned out, and the clock keeps its real values.
import { spawn } from "node:child_process";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import gifenc from "gifenc";
import sharp from "sharp";
import { C, svg, text, win } from "../src/draw.mjs";

const { GIFEncoder, applyPalette, quantize } = gifenc;
const here = import.meta.dirname;
const out = join(here, "..");
const FPS = 25;
const GIF_FPS = 12.5;
const SCALE = 0.72;
const TYPING = 1.8;
const WAIT = { record: 3, compile: 7 };
const READ = 0.5; // a screen full of text stays longer
const HOLD = 1; // seconds a still screen stays, at most
const LAST = 4.5;

const numbers = readdirSync(join(here, "frames")).filter((name) => name.startsWith("frame-text-")).map((name) => name.match(/\d+/)[0]).sort();
const terminal = async (n) => sharp(join(here, `frames/frame-text-${n}.png`)).flatten({ background: "#ffffff" }).composite([{ input: join(here, `frames/frame-cursor-${n}.png`) }]).removeAlpha().raw().toBuffer({ resolveWithObject: true });

// Pass 1: which rows changed since the frame before.
const ROW = 47;
const kept = [];
let before = null;
let screen = "record";
let still = 0;
let credit = 0;
let waiting = 0;
let full = false;
for (const n of numbers) {
  const { data, info } = await terminal(n);
  const stride = info.width * 3;
  let first = -1;
  let last = -1;
  for (let y = 0; y < info.height; y++) {
    if (before && data.compare(before, y * stride, (y + 1) * stride, y * stride, (y + 1) * stride) === 0) continue;
    if (first < 0) first = y;
    last = y;
  }
  // `clear` empties the screen: the next command has begun.
  if (first === -1) still++;
  else still = 0;
  const changed = first < 0 ? 0 : last - first;
  const left = first < 0 ? 0 : first;
  // A line that changes while nothing is typed is the clock. It sits below the command, with its dot in the first column.
  let dot = false;
  if (changed > 0 && changed <= ROW) {
    for (let y = left; y <= last && !dot; y++) for (let x = 24; x < 44; x++) {
      const at = y * stride + x * 3;
      if (data[at] > 200 && data[at + 1] < 110 && data[at + 2] < 60) { dot = true; break; }
    }
    if (!dot && left > ROW * 2) {
      for (let y = Math.max(0, left - 20); y <= Math.min(info.height - 1, last + 20) && !dot; y++) for (let x = 24; x < 44; x++) {
        const at = y * stride + x * 3;
        if (data[at] > 200 && data[at + 1] < 110 && data[at + 2] < 60) { dot = true; break; }
      }
    }
  }
  if (changed > ROW * 6 && kept.length > 40 && screen === "record") screen = "compile";
  // The clock ticks every few frames. In between nothing moves, and that is still waiting.
  waiting = dot ? 8 : changed > ROW ? 0 : Math.max(0, waiting - 1);
  if (changed > 0) full = changed > ROW * 14;
  const speed = waiting > 0 ? WAIT[screen] : full && still > 0 && still < 1.5 * FPS ? READ : still > HOLD * FPS ? Infinity : TYPING;
  credit += 1 / speed;
  before = data;
  for (; credit >= FPS / GIF_FPS; credit -= FPS / GIF_FPS) kept.push(n);
}
if (kept.at(-1) !== numbers.at(-1)) kept.push(numbers.at(-1));

// Pass 2: compose.
const meta = await sharp(join(here, `frames/frame-text-${numbers[0]}.png`)).metadata();
const w = Math.round(meta.width * SCALE);
const h = Math.round(meta.height * SCALE);
const W = w + 44 + (w % 2);
const H = h + 78 + (h % 2);
const frame = await sharp(Buffer.from(svg(W, H, [
  win(20, 12, W - 42, h + 26, "payouts-to-sheet"),
  text("this recording, one real session, waits shortened. Benchmark medians: README fig. 03", 20, H - 14, { font: "mono", size: 14, fill: C.mute }),
  text("claude-opus-5-5", W - 22, H - 14, { font: "mono", size: 14, fill: C.mute, align: "right" }),
].join(""), "byrote demo"))).flatten({ background: "#ffffff" }).removeAlpha().png().toBuffer();
const compose = async (n) => {
  const { data, info } = await terminal(n);
  const screenshot = await sharp(data, { raw: info }).resize(w, h, { kernel: "lanczos3" }).png().toBuffer();
  return sharp(frame).composite([{ input: screenshot, left: 22, top: 36 }]).ensureAlpha().raw().toBuffer();
};

const video = spawn("ffmpeg", [
  "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgba", "-s", `${W}x${H}`, "-r", String(GIF_FPS), "-i", "-",
  "-c:v", "libx264", "-crf", "24", "-preset", "slow", "-pix_fmt", "yuv420p", "-movflags", "+faststart", join(out, "demo.mp4"),
  "-c:v", "libvpx-vp9", "-crf", "36", "-b:v", "0", "-pix_fmt", "yuv420p", join(out, "demo.webm"),
], { stdio: ["pipe", "inherit", "inherit"] });

const CLEAR = 63;
const sample = Buffer.concat(await Promise.all([0.05, 0.3, 0.55, 0.75, 0.9, 1].map((at) => compose(kept[Math.min(kept.length - 1, Math.floor(at * kept.length))]))));
const palette = [...quantize(sample, CLEAR, { format: "rgb565" })];
while (palette.length <= CLEAR) palette.push([255, 0, 255]);
const gif = GIFEncoder();
let shown = null;
for (const [i, n] of kept.entries()) {
  const pixels = await compose(n);
  const hold = i === kept.length - 1 ? Math.round(LAST * GIF_FPS) : 1;
  for (let k = 0; k < hold; k++) if (!video.stdin.write(pixels)) await new Promise((resolve) => video.stdin.once("drain", resolve));
  const index = applyPalette(pixels, palette.slice(0, CLEAR), "rgb565");
  const diff = shown ? index.map((value, at) => (value === shown[at] ? CLEAR : value)) : index;
  gif.writeFrame(diff, W, H, { ...(i === 0 ? { palette } : {}), transparent: i > 0, transparentIndex: CLEAR, delay: (1000 / GIF_FPS) * hold, dispose: 1 });
  shown = index;
}
gif.finish();
writeFileSync(join(out, "demo.gif"), gif.bytes());
video.stdin.end();
await new Promise((resolve) => video.on("close", resolve));
console.log(`${kept.length} frames of ${numbers.length}, ${(kept.length / GIF_FPS + LAST).toFixed(1)} s, ${W}x${H}, ${(gif.bytes().length / 1e6).toFixed(2)} MB`);
