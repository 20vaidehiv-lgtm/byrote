import { C, line, rect, stripe, svg, text, win } from "./draw.mjs";

const mono = (size = 15, extra = {}) => ({ font: "mono", size, ...extra });
const bold = (size = 15, extra = {}) => ({ font: "bold", size, ...extra });
const cross = ' stroke-width="1.5"';
const check = (x, y, label) =>
  rect(x + 0.5, y - 10.5, 11, 11, C.white, C.ink) + line(x + 3, y - 8, x + 9, y - 2, C.ink, cross) + line(x + 9, y - 8, x + 3, y - 2, C.ink, cross) + text(label, x + 20, y, mono(14));
const arrow = (points) => {
  const [[x1, y1], [x2, y2]] = points.slice(-2);
  const [dx, dy] = [Math.sign(x2 - x1), Math.sign(y2 - y1)];
  const head = `M${x2} ${y2}L${x2 - dx * 9 - dy * 5} ${y2 - dy * 9 - dx * 5}L${x2 - dx * 9 + dy * 5} ${y2 - dy * 9 + dx * 5}Z`;
  return `<path d="M${points.map((p) => p.join(" ")).join("L")}" fill="none" stroke="${C.ink}" stroke-width="2"/><path d="${head}" fill="${C.ink}"/>`;
};
const step = (number, name, x, y) => text(number, x, y, mono(13, { fill: C.mute })) + text(name, x + 24, y, { font: "sans", size: 22, track: -0.03 });

const seconds = (ms) => (ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`);
const thousands = (value) => String(Math.round(value)).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const dollars = (value) => (value === 0 ? "$0.00" : `$${value.toFixed(4)}`);

/** fig. 02: the loop. Read along the top, down the right side, and back along the bottom. */
export function loop(results) {
  const { agent, compiled } = results.tasks[0];
  const W = 284;
  const H = 178;
  const X = [20, 358, 696];
  const Y = [52, 322];
  const note = (label, x, y) => text(label, x + 18, y + 162, mono(13, { fill: C.mute }));
  const body = [
    step("1", "record", X[0], Y[0] - 14),
    win(X[0], Y[0], W, H, "trace.json", [
      text("agent", X[0] + 18, Y[0] + 52, bold()), text(dollars(agent.medianCostUsd), X[0] + W - 18, Y[0] + 52, mono(15, { align: "right", fill: C.mute })),
      ...["sheets.get_rows", "payments.list_payouts", "sheets.append_rows"].map((name, i) => text(">", X[0] + 18, Y[0] + 80 + i * 25, mono(15, { fill: C.mute })) + text(name, X[0] + 38, Y[0] + 80 + i * 25, mono())),
      note("real inputs, real outputs", X[0], Y[0]),
    ].join("")),
    step("2", "compile", X[1], Y[0] - 14),
    win(X[1], Y[0], W, H, "workflow.ts", [
      ...["export default async", "function run(input, {", "  tools, llm, approval", "}) { ... }"].map((row, i) => text(row, X[1] + 18, Y[0] + 52 + i * 25, i === 2 ? bold() : mono())),
      note("one typed module, readable", X[1], Y[0]),
    ].join("")),
    step("3", "verify", X[2], Y[0] - 14),
    win(X[2], Y[0], W, H, "checks.txt", [
      ...["replays the recording", "same writes as the agent", "follows changed data", "dry run on live data"].map((row, i) => check(X[2] + 18, Y[0] + 52 + i * 25, row)),
      note("no model grades this", X[2], Y[0]),
    ].join("")),
    step("4", "approve", X[2], Y[1] - 14),
    win(X[2], Y[1], W, H, "a person", [
      text("Activate v1?", X[2] + W / 2, Y[1] + 72, { font: "sans", size: 24, track: -0.03, align: "center" }),
      rect(X[2] + 42.5, Y[1] + 94.5, 90, 34, C.white, C.ink), text("No", X[2] + 88, Y[1] + 117, mono(15, { align: "center" })),
      rect(X[2] + 152, Y[1] + 94, 92, 36, C.ink), text("Yes", X[2] + 198, Y[1] + 117, bold(15, { align: "center", fill: C.white })),
      note("nothing activates itself", X[2], Y[1]),
    ].join("")),
    step("5", "run", X[1], Y[1] - 14),
    win(X[1], Y[1], W, H, "every morning", [
      rect(X[1] + 18, Y[1] + 38, W - 36, 72, C.ink), text(seconds(compiled.medianMs), X[1] + 32, Y[1] + 84, bold(29, { fill: C.white })), text(dollars(compiled.medianCostUsd), X[1] + W - 32, Y[1] + 84, bold(29, { fill: C.white, align: "right" })),
      text(`${thousands(compiled.medianTokens)} tokens`, X[1] + 18, Y[1] + 136, mono(15)), note("resumes after a crash", X[1], Y[1]),
    ].join("")),
    step("6", "repair", X[0], Y[1] - 14),
    win(X[0], Y[1], W, H, "v1 to v2", [
      text("when an API changes", X[0] + 18, Y[1] + 52, mono(15)),
      rect(X[0] + 10, Y[1] + 66, W - 20, 26, "#fbe9e7"), rect(X[0] + 10, Y[1] + 92, W - 20, 26, "#e8eaf6"),
      text("- amount: p.amount", X[0] + 18, Y[1] + 84, mono(15, { fill: C.red })), text("+ amount: p.amount_minor", X[0] + 18, Y[1] + 110, mono(15, { fill: C.blue })),
      note("a proposed diff", X[0], Y[1]),
    ].join("")),
    arrow([[X[0] + W + 8, 141], [X[1] - 8, 141]]), arrow([[X[1] + W + 8, 141], [X[2] - 8, 141]]),
    arrow([[X[2] + W - 40, Y[0] + H + 8], [X[2] + W - 40, Y[1] - 8]]),
    arrow([[X[2] - 8, 411], [X[1] + W + 10, 411]]), arrow([[X[1] - 8, 411], [X[0] + W + 10, 411]]),
    arrow([[X[0] + W - 40, Y[1] - 8], [X[0] + W - 40, 262], [X[2] + 130, 262], [X[2] + 130, Y[0] + H + 10]]),
    rect(392, 250, 216, 24, C.white), text("back through verify, as v2", 500, 267, mono(13, { align: "center", fill: C.mute })),
  ].join("");
  return svg(1000, 520, body, "Record, compile, verify, approval by a person, run, and repair, which goes back through verify");
}

/** fig. 03: the receipt, printed from the measured results. */
export function receipt(results) {
  const x = 60;
  const right = 940;
  const cols = [560, 750, right];
  const out = [];
  let y = 72;
  const dash = () => out.push(line(x, y, right, y, C.ink, ' stroke-dasharray="3 5"'));
  const row = (label, side, style) => {
    out.push(text(label, x, y, style));
    [seconds(side.medianMs), thousands(side.medianTokens), dollars(side.medianCostUsd)].forEach((value, i) => out.push(text(value, cols[i], y, { ...style, align: "right" })));
  };
  out.push(text("item", x, y, mono(15, { fill: C.mute })));
  ["time", "tokens", "cost"].forEach((name, i) => out.push(text(name, cols[i], y, mono(15, { align: "right", fill: C.mute }))));
  y += 16;
  for (const task of results.tasks) {
    dash();
    y += 36;
    out.push(text(task.title, x, y, { font: "sans", size: 23, track: -0.03 }));
    y += 32;
    row("agent, every run", task.agent, mono(18));
    y += 14;
    out.push(rect(x - 12, y, right - x + 24, 38, C.ink));
    y += 25;
    row(task.compiled.llmSteps ? `compiled, ${task.compiled.llmSteps} llm() steps` : "compiled", task.compiled, bold(18, { fill: C.white }));
    y += 37;
    const { compile, compiled, breakEvenRuns } = task;
    out.push(text(`${seconds(compiled.medianProcessMs)} from the command line. Compiled once for $${compile.costUsd.toFixed(2)} in ${Math.round(compile.ms / 1000)} s, paid back on run ${breakEvenRuns}.`, x, y, mono(14, { fill: C.mute })));
    y += 20;
  }
  dash();
  y += 30;
  const counts = results.tasks.map((task) => task.compiled.runs);
  for (const note of [
    `Medians of ${results.tasks[0].agent.runs} agent runs per task, and of ${counts.slice(0, -1).join(", ")} and ${counts.at(-1)} compiled runs. ${results.model}, ${results.date}.`,
    "Compiled time is the workflow itself. The command line adds starting Node and the tool servers.",
    "The tools are local stand-ins that speak MCP: near zero latency, on both sides.",
  ]) {
    out.push(text(note, x, y, mono(14, { fill: C.mute })));
    y += 22;
  }
  y += 4;
  out.push(stripe(x, y, right - x, 12));
  y += 34;
  return svg(1000, y + 20, win(20, 12, 960, y - 8, "receipt.txt", out.join("")), "Benchmark receipt: agent runs against compiled runs, on three tasks");
}

/** fig. 01: the same task done three times, drawn to scale from measured runs. */
export function problem(results) {
  const { agentRuns, compiled } = results.tasks[0];
  const runs = agentRuns.slice(0, 3);
  const [x, full] = [150, 800];
  const scale = full / Math.max(...runs.map((run) => run.ms));
  const out = [];
  let y = 62;
  for (const [i, run] of runs.entries()) {
    out.push(text(`run ${i + 1}`, 44, y + 23, mono(15)));
    out.push(rect(x, y, run.ms * scale, 36, C.ink), text("thinking it through again", x + 16, y + 23, mono(15, { fill: C.white })));
    out.push(text(`${seconds(run.ms)}  ${thousands(run.tokens)} tokens  ${dollars(run.costUsd)}`, x + run.ms * scale - 16, y + 23, mono(15, { fill: C.white, align: "right" })));
    y += 50;
  }
  y += 12;
  out.push(line(44, y, x + full, y, C.ink, ' stroke-dasharray="3 5"'));
  y += 20;
  const sliver = Math.max(1, compiled.medianMs * scale);
  out.push(text("by rote", 44, y + 23, bold(15)), rect(x, y, sliver, 36, C.red));
  out.push(text(`${seconds(compiled.medianMs)}  ${thousands(compiled.medianTokens)} tokens  ${dollars(compiled.medianCostUsd)}`, x + sliver + 16, y + 23, bold(15)));
  y += 66;
  out.push(text(`To scale. Three measured runs of the same task, and the compiled median. ${results.model}, ${results.date}.`, 44, y, mono(13, { fill: C.mute })));
  return svg(1000, y + 42, win(20, 12, 960, y + 14, "same task, every morning", out.join("")), "Three runs of the same task take the agent about as long each time; the compiled run is a sliver");
}
