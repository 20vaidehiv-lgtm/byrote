// Plays demo.tape and keeps the frames. Usage: npm run demo:record (needs vhs, ttyd, ffmpeg and a signed-in claude CLI)
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";

/** The terminal's browser only takes installed TrueType fonts, and npm has Plex Mono as WOFF: the same tables, compressed. */
function toTrueType(woff) {
  const count = woff.readUInt16BE(12);
  const tables = Array.from({ length: count }, (_, i) => {
    const at = 44 + i * 20;
    const [offset, packed, size] = [woff.readUInt32BE(at + 4), woff.readUInt32BE(at + 8), woff.readUInt32BE(at + 12)];
    const body = woff.subarray(offset, offset + packed);
    return { tag: woff.subarray(at, at + 4), checksum: woff.subarray(at + 16, at + 20), data: packed < size ? inflateSync(body) : body };
  });
  const power = Math.floor(Math.log2(count));
  const head = Buffer.alloc(12);
  woff.copy(head, 0, 4, 8);
  head.writeUInt16BE(count, 4);
  head.writeUInt16BE(2 ** power * 16, 6);
  head.writeUInt16BE(power, 8);
  head.writeUInt16BE(count * 16 - 2 ** power * 16, 10);
  let offset = 12 + count * 16;
  const records = [];
  const bodies = [];
  for (const { tag, checksum, data } of tables) {
    const place = Buffer.alloc(8);
    place.writeUInt32BE(offset, 0);
    place.writeUInt32BE(data.length, 4);
    records.push(tag, checksum, place);
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    bodies.push(padded);
    offset += padded.length;
  }
  return Buffer.concat([head, ...records, ...bodies]);
}

const require = createRequire(import.meta.url);
const fonts = mkdtempSync(join(tmpdir(), "byrote-fonts-"));
for (const weight of ["Regular", "Bold", "Italic"]) {
  writeFileSync(join(fonts, `${weight}.ttf`), toTrueType(readFileSync(require.resolve(`@ibm/plex-mono/fonts/complete/woff/IBMPlexMono-${weight}.woff`))));
}
const config = join(fonts, "fonts.conf");
writeFileSync(config, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><include ignore_missing="yes">/etc/fonts/fonts.conf</include><dir>${fonts}</dir></fontconfig>`);
const { status } = spawnSync("vhs", ["demo.tape"], { cwd: import.meta.dirname, stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, FONTCONFIG_FILE: config } });
process.exit(status ?? 1);
