// What an agent printed, cut down to what its adapter reads. The rest names folders, plugins and sessions of whoever ran it.
const READ = { claude: ["assistant", "result"], codex: ["turn.completed", "turn.failed", "error", "item.completed"], pi: ["tool_execution_end", "message_end"], opencode: null };
const PRIVATE = new Set(["session_id", "uuid", "cwd", "thread_id", "responseId", "signature", "thinkingSignature", "request_id", "permission_denials", "modelUsage"]);

const strip = (value) =>
  Array.isArray(value) ? value.map(strip)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([key]) => !PRIVATE.has(key)).map(([key, item]) => [key, strip(item)]))
      : value;

export function keep(agent, raw) {
  const types = READ[agent];
  return raw.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)).filter((event) => !types || types.includes(event.type)).map((event) => `${JSON.stringify(strip(event))}\n`).join("");
}
