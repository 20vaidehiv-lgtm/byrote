# API

Everything the CLI does goes through one class.

```ts
import { Byrote } from "byrote";

const byrote = await Byrote.open({ root: process.cwd() });

const trace = await byrote.record({ name: "payouts", task: "…", confirm: async (tool, args) => askSomeone(tool, args) });
const { version } = await byrote.compile(trace.id);
const { report, approvalId } = await byrote.verify(version.workflow, { live: true });

// A person decides, in your interface.
if (approvalId) await byrote.decide(approvalId, { approved: true, by: "ada" });

const runtime = await byrote.runtime();
const { id } = await runtime.start("payouts", {}, { dedupeKey: "payouts:2026-12-16" });
const run = await runtime.wait(id); // completed, failed, or waiting for a person
```

| Export | |
| --- | --- |
| `Byrote` | a project: config, database, tools |
| `Store` | workflows, versions, runs, steps, approvals, investigations |
| `Runtime` | `start`, `wait`, `decide`, `sweep`, `recover`, `prune` |
| `Worker` | what `byrote serve` runs |
| `authorize`, `evaluate` | the policy, with and without a permit |
| `guarded`, `connectServers` | build a transport. Both keep the policy in place |
| `receipt`, `timeline` | the reports as data |
| `sign`, `checkSignature` | webhook signatures |
| `AGENTS`, `adapterProvider` | the agent adapters, and how to write one |
| `ByroteError` | every error has a stable `code` |

## Use another model

Pass your own `provider` to `Byrote.open`. It implements `LlmProvider`: `complete` for typed answers, `runAgent` for recording.

## Use another transport

Tools do not have to be MCP servers. Build a transport with `guarded(tools, send)` and pass it as `transport`. It only calls `send` with a valid permit.
