# Workflows

A workflow is one module. byrote generates it, you can read it in a minute, and you can write one by hand with the same rules.

```ts
export const inputSchema = {
  type: "object",
  properties: { channel: { type: "string", default: "#support" } },
  additionalProperties: false,
} as const;

export default async function run(input: InputOf<typeof inputSchema>, { tools, llm, approval, agent }: WorkflowContext) {
  const { tickets } = await tools.helpdesk.list_tickets({ date: "2026-12-15" });
  // ...
}
```

`InputOf`, `WorkflowContext` and the types of every tool are declared for you. The module is type checked before it is accepted.

## `tools.server.tool(args)`

A durable call to an MCP tool. Once it has finished it is never made again, even after a crash. Writes go through the [policy](./policy), and an `ask` pauses the run until someone decides.

## `llm({ name, task, input, schema })`

One judgment by a model, with an answer that has to match the JSON Schema. This is the only place a model runs. Calls started together run together.

```ts
const { category } = await llm({
  name: "classify_ticket",
  task: "Classify this support ticket.",
  input: { subject, body },
  schema: { type: "object", properties: { category: { type: "string", enum: ["billing", "bug"] } }, required: ["category"], additionalProperties: false } as const,
});
```

## `approval({ title, details })`

Pauses the run until a person answers. It can wait for days: nothing is kept in memory. Returns `{ approved, by, note }`.

## `agent({ name, task, context, schema })`

Hands one step back to a full agent, limited to the tools this version was granted. Use it for the case the script cannot cover.

## What a script cannot do

No imports, network, file system, environment, timers or `Intl`. `new Date()` returns the time the run started, so a replay sees the same clock. Throw an `Error` for anything unexpected: a stopped run becomes an [investigation](./repair), a wrong write does not.

## Triggers

Choose one when you compile.

| Trigger | How |
| --- | --- |
| manual | the default: `byrote run` |
| cron | `--cron "0 7 * * *"`. UTC, or set `timezone` in a trigger file |
| webhook | `--webhook /orders`, with the secret in `BYROTE_WEBHOOK_SECRET`. See [below](#signed-webhooks) |
| poll | `--trigger trigger.json` |

```json
{ "type": "poll", "tool": "helpdesk.list_tickets", "args": { "status": "new" }, "everySeconds": 60, "itemsPath": "tickets", "idPath": "id" }
```

A poll tool has to be read-only. Each new id starts one run, with the item as `input.item`.

### Signed webhooks

The body is the workflow's input. Sign it with the secret. `BYROTE_WEBHOOK_SECRET` holds it, unless a trigger file names another variable in `secretEnv`:

```
X-Byrote-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<body>">
```

`sign(secret, body)` from the package does this. The same delivery sent twice starts one run.
