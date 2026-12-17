# Quickstart

You need Node 22.13 or later. Nothing else for the first part: no API key, no Postgres, no account.

## See the whole loop

```bash
npx byrote demo
```

It replays a real recording on local stand-ins for a payments service and a spreadsheet, verifies the module, asks for your approval, runs it and prints the receipt. Everything lands in a new folder, `byrote-demo`, where every command below works.

With a signed-in agent on your machine, `npx byrote demo --live` records and compiles from scratch.

## Use your own tools

byrote reads the same `.mcp.json` as your agent.

```bash
npm install --save-dev byrote
npx byrote init
npx byrote doctor
```

### 1. Record

```bash
npx byrote record payouts-to-sheet "Every morning, append yesterday's payouts to the Finance sheet. Days are UTC."
```

The agent does the task for real. Reads go through. For each write byrote asks you first, unless you pass `--allow-writes` or your [policy](./policy) allows it.

Spell out the rules that matter: time zone, order, rounding. The recording is what every later run repeats.

### 2. Compile

```bash
npx byrote compile payouts-to-sheet --cron "0 7 * * *"
```

You get one TypeScript module. `byrote show payouts-to-sheet` prints it again.

### 3. Verify and approve

```bash
npx byrote verify payouts-to-sheet
npx byrote approve payouts-to-sheet
```

`verify` replays the recording, then does a dry run on live data with the writes held back. `approve` shows what the agent read and wrote. Check the dates, the amounts and the names. If the recording is wrong, every run will be wrong in the same way.

### 4. Run

```bash
npx byrote run payouts-to-sheet
npx byrote receipt payouts-to-sheet
```

To fire triggers and pick up interrupted runs, keep [`byrote serve`](./operate) running.
