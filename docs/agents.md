# Agents

byrote can drive a signed-in agent CLI to record, to compile and to repair. Choose one per command, or in the [config](./config).

```bash
npx byrote record payouts "…" --agent codex
npx byrote compile payouts --agent claude --model claude-opus-5-5
```

While it records, the agent gets byrote's tools and none of its own: no shell, no file access, no web. If it uses a built-in tool anyway, the recording fails.

## Tested

<!-- table:agents -->

| Agent | Version | Adapter works | Model | Passed the task | Recording, median | Tokens | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Claude Code | 2.1.337 | yes | claude-opus-5-5 | **3 of 3** | 14.2 s | 10,639 | $0.058 |
| Codex CLI | 0.154.0 | yes | gpt-5.6-luna, the CLI default | **3 of 3** | 36.0 s | 112,731 | not reported |
| OpenCode | 2.0.32 | yes | Qwen3.8 27B Q8_0, local | **2 of 3** | 173.5 s | 7,845 | local, no API cost |
| Codex CLI | 0.154.0 | yes | Qwen3.8 27B Q8_0, local | **0 of 3** | none | not reported | local, no API cost |
| Pi | 1.8.0 | yes | Qwen4 35B-A3B Q4_K_M, community build, local | **2 of 3** | 49.5 s | 9,399 | local, no API cost |
| OpenCode | 2.0.32 | yes | Qwen4 35B-A3B Q4_K_M, community build, local | **0 of 3** | 83.4 s | 13,263 | local, no API cost |
| Codex CLI | 0.154.0 | yes | Qwen4 35B-A3B Q4_K_M, community build, local | **0 of 3** | none | not reported | local, no API cost |

<sub>Measured 2026-12-16 on the payouts task, three attempts per row, none repeated. An attempt passes only if the agent's own result, the compile, the verification and a cold run were all correct. "Adapter works" means at least one attempt with that agent, with any model, passed: a model that gets the task wrong does not make the agent unsupported. Every attempt is listed in [bench/agents.json](https://github.com/lowcodrAI/byrote/blob/main/bench/agents.json).</sub>

<!-- /table -->

A low score means the model often gets this task or the module wrong. It does not mean that a wrong version was activated: verification refused it, or the recording was already wrong, which is what your approval is for.

Two local models were tried, each behind an OpenAI-compatible endpoint: Qwen3.8 27B (Q8_0), and Qwen4 35B-A3B in a community build (abliterated, Q4_K_M). The official 35B weights were not tested. Times leave out loading the model, which took between 40 seconds and 4 minutes the first time.

Why the local attempts failed:

- **OpenCode**, with the 27B, 1 of 3: the model looked for a shell to explore the folder and never called a tool it had. With the 35B, 3 of 3: once it looked for a shell, twice it asked for the wrong day.
- **Codex CLI**, 6 of 6 with both models: the model called tools that do not exist in this run, such as `codex`, `sheets` or `finance`, so byrote stopped it before anything was recorded. The same adapter passed 3 of 3 with Codex's own default model.
- **Pi**, with the 35B, 1 of 3: the module did not compile after four tries, and the recording had already asked for the wrong 20 minutes of the day.

With a hosted model, Codex CLI also had runs that failed before the task text named the year: it counted the wrong year once, and the wrong time zone once. Those runs are in [the benchmark notes](./benchmarks).

## A session you already had <Badge type="warning" text="experimental" />

If Claude Code already did the task, you do not need to run it again. Its session files are in `~/.claude/projects/<folder>/`, one `.jsonl` per session:

```bash
npx byrote import ~/.claude/projects/<folder>/<session>.jsonl --name payouts-to-sheet
npx byrote compile payouts-to-sheet
```

The import keeps the MCP calls to the servers in your `byrote.config.json`, with their real arguments and results. Then the recording goes through the same compile, verification and approval as any other.

It refuses, rather than guess, when:

- a call has no result in the file, or the client cut the result short because it was too long,
- the session used tools byrote cannot replay, such as the shell or file edits. If they did not matter to the task, pass `--allow-other-tools` and they are left out,
- a subagent made calls, or a server in the session is not in your config.

Secrets are redacted before anything is stored. The file has token counts but no price, so the receipt shows the cost as not reported. The task is the session's first message; pass `--task` if that was not it.

Codex sessions cannot be imported: Codex calls MCP tools from code it writes, and its session file keeps that code and what it printed, not each call and its result. Record those with `byrote record --agent codex`.

A session is only as right as it was. The approve screen shows what was read and written: check it.

## Any other agent

`byrote proxy` is an MCP server that wraps your MCP servers and writes down what passes through. Any MCP client can use it:

```json
{ "mcpServers": { "byrote": { "command": "npx", "args": ["-y", "byrote", "proxy", "payouts-to-sheet"] } } }
```

Do the task, disconnect, and compile the recording. Writes are refused unless the policy allows them or you add `--allow-writes`.

Grok has no adapter and was not tested. It should work through the proxy if it can connect to a stdio MCP server.

## A model without an agent

With `ANTHROPIC_API_KEY` set, or `"provider": "anthropic"`, byrote calls the API directly. The [API page](./api) shows how to plug in something else.
