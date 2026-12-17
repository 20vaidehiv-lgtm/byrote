import { C, rect, svg, text, win } from "./draw.mjs";
import { wordmark } from "./wordmark.mjs";

const BANDS = [C.blue, C.plum, C.red, C.orange];

export const favicon = () =>
  svg(64, 64, [
    rect(0, 0, 64, 64, C.ink),
    text("b", 32, 46, { font: "heavy", size: 52, fill: C.white, align: "center" }),
    ...BANDS.map((fill, i) => rect(0, 52 + i * 3, 64, 3, fill)),
  ].join(""), "byrote");

/** What GitHub and chat apps show for a link: 1280 by 640. */
export function card(results) {
  const { agent, compiled } = results.tasks[0];
  return svg(1280, 640, [
    rect(0, 0, 1280, 640, C.white),
    ...BANDS.map((fill, i) => rect(0, i * 5, 1280, 5, fill)),
    `<g transform="translate(80 208)">${wordmark(0, 0, 150).markup}</g>`,
    text("Code Mode writes code every run.", 80, 322, { font: "sans", size: 50, track: -0.04, fill: C.mute }),
    text("byrote writes it once.", 80, 384, { font: "sans", size: 50, track: -0.04 }),
    win(80, 446, 1118, 132, "receipt.txt", [
      text("agent run", 112, 506, { font: "mono", size: 24, fill: C.mute }),
      text(`${(agent.medianMs / 1000).toFixed(1)} s   $${agent.medianCostUsd.toFixed(4)}`, 112, 552, { font: "bold", size: 34 }),
      rect(640, 469, 557, 108, C.ink),
      text("compiled run", 672, 506, { font: "mono", size: 24, fill: "#b5b5b5" }),
      text(`${Math.round(compiled.medianMs)} ms   $${compiled.medianCostUsd.toFixed(2)}`, 672, 552, { font: "bold", size: 34, fill: C.white }),
    ].join("")),
    text(`median of ${agent.runs} runs`, 112, 616, { font: "mono", size: 18, fill: C.mute }),
    text(`workflow time, median of ${compiled.runs} runs`, 672, 616, { font: "mono", size: 18, fill: C.mute }),
  ].join(""), "byrote: Code Mode writes code every run, byrote writes it once");
}
