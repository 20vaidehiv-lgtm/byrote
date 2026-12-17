# byrote

TypeScript library and CLI: record an agent's tool calls, compile them into one typed module, verify it, run it durably without a model.

## Commands
- `npm run typecheck` · `npm test` (builds first: the sandbox child always runs from `dist/`)
- Postgres suites run when `BYROTE_TEST_DATABASE_URL` is set, e.g. `postgres://postgres:postgres@localhost:5499/postgres`
- `node bin/byrote.js demo --yes` runs the whole loop locally, with no key

## Invariants. Do not break these, and do not add a way around them
- `authorize()` in `src/policy.ts` is the only place that mints a permit. `src/mcp/transport.ts` is the only file that talks to a tool server, and it demands one.
- A write's intent is on disk before the call leaves; its result right after. An intent without a result is never silently retried, unless the tool is idempotent.
- `src/verify` derives its fixtures from the recording. Nothing a model wrote may enter them.
- A version is immutable. It becomes active only through `Store.activate`, which checks the verification and the approval.
- Every SQL statement filters on `tenant_id`.
- A published number is a measurement: it names the model, the date and the command that reproduces it.

## Style
- Small files, no framework. Comments say why, not what.
- The CLI prints facts in plain words. No emoji, no exclamation marks.
- `byrote` is always lowercase.
