# Threat model

What byrote protects, from whom, and where it stops.

## What is worth protecting

- The systems behind your tools: a write that nobody meant to allow.
- The credentials of your tool servers.
- The meaning of an approval: what a person read is what runs.
- One tenant's data from another tenant.

## Who is not trusted

| Actor | Why |
| --- | --- |
| The generated module | a model wrote it, from data anyone may have put in a ticket or an invoice |
| Tool output | same reason: it can carry instructions |
| The agent being recorded | it decides which calls to make |
| An agent connected to `byrote mcp` | it may be talked into anything |
| Whoever can reach the webhook port | it is a network port |

Trusted: your config file, your database, the machine byrote runs on, and the MCP servers you configured.

## Threats and answers

| Threat | Answer | Test |
| --- | --- | --- |
| A code path reaches a tool without the policy | The transport only accepts a single-use permit tied to one exact call. Only `authorize()` can mint one | `test/policy.test.ts` |
| The script escapes its isolate | Second wall: a child process with an empty environment (on Windows, only `SystemRoot` and `WINDIR`, which Node needs to start) and Node's permission model. isolated-vm below 6.2.0 and 7.0.0 are refused (GHSA-864f-rcv7-6rh4) | `test/sandbox.test.ts` |
| The script loops, allocates or floods | Limits on time, memory and calls, enforced by the host | `test/sandbox.test.ts` |
| A crash repeats a write | Intent before, result after, and a person when it is in doubt | `test/crash.test.ts` |
| The module hard-codes the recorded answer | The source data is changed and the writes have to follow | `test/verify.test.ts` |
| The version is altered after approval | The approval is for a content hash, checked on every load | `test/runtime.test.ts` |
| A tool changes under an approved version | Input schemas are pinned, read results are checked against the recorded shape | `test/runtime.test.ts` |
| A repair asks for more power | A repair can never add a tool | `test/runtime.test.ts` |
| A forged or replayed webhook | HMAC over timestamp and body, a five-minute window, and a dedupe key | `test/triggers.test.ts` |
| Secrets end up in a recording | Known credential shapes and field names are redacted before anything is stored | `test/units.test.ts` |
| An agent approves its own work over MCP | No MCP tool approves, rejects, activates, exposes or edits the policy | `test/toolbox.test.ts` |

## Where it stops

**The child's environment.** On Linux and macOS the sandbox child starts with no environment variables at all. On Windows it gets two, `SystemRoot` and `WINDIR`: without them Node cannot load system libraries, seed its random numbers or open sockets. Both name the Windows folder, the same on every machine. Nothing else passes, so no token, key or path from your shell reaches a script. `test/sandbox.test.ts` checks both lists, and that the one place that starts the child uses them.

**An agent with a shell on the same account.** `byrote approve` refuses to run when the environment says an agent started it. That is a speed bump, not a boundary. An agent with a shell can unset the variable, and it can edit the SQLite file or the config directly.

If the agent is not trusted, put the approvals where it cannot reach them:

1. Use Postgres, and run `byrote serve` under another OS user or on another host.
2. Keep the connection string and `byrote.config.json` readable by that user only.
3. Approve from that account.
4. Give the agent no database credentials at all. To let it start workflows, use a signed webhook instead of a local `byrote mcp`.

**A wrong recording.** Verification proves that the module does what the agent did. It cannot prove that the agent did the right thing.

**Redaction is a filter.** It knows common key formats and field names. It does not know that a customer name is private. Recordings hold real data, so treat the database accordingly.

**What a model sees.** Recording, compiling, repairing and `llm()` steps send data to the model you configured. A compiled run without `llm()` sends nothing.

**A hostile MCP server.** It runs with whatever access you gave it. byrote controls which calls reach it, not what it does with them.

## Reporting

See [SECURITY.md](https://github.com/lowcodrAI/byrote/blob/main/SECURITY.md).
