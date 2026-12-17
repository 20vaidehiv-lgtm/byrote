# Repair

When a run fails, byrote opens an investigation. Failures with the same workflow, step and error code share one, so a broken API at 3 a.m. gives you one thing to look at and not forty.

```bash
npx byrote investigations
npx byrote timeline run_1a2b3c
npx byrote repair inv_1a2b3c
```

`repair` gives a model the recording, the failed run and the current module, and asks for the smallest change. The proposal has to pass the same checks as any version, and has to get through the run that failed. Then you see the diff.

```bash
npx byrote approve payouts-to-sheet
```

Runs that are in progress finish on the version they started with.

## What usually breaks

| Code | Meaning |
| --- | --- |
| `SCHEMA_DRIFT` | a tool changed its input schema, or is gone. Stopped before the first call |
| `OUTPUT_DRIFT` | a read returned a shape that was not in the recording |
| `TOOL_ERROR` | the tool answered with an error |
| `TOOL_UNAVAILABLE` | the server could not be reached after three tries |
| `SCRIPT_ERROR` | the module threw |
| `POLICY_DENIED`, `APPROVAL_REJECTED` | the policy or a person said no |
| `LLM_OUTPUT_INVALID` | an `llm()` answer did not match its schema |
| `LIMIT_WALL_CLOCK`, `LIMIT_MEMORY`, `LIMIT_TOOL_CALLS` | a limit was reached |
| `NON_DETERMINISM` | a replay asked for a different call than the journal has |

A repair can follow a tool whose schema changed. It can never add a tool the approved version did not have.

If the module is right and the outside world was wrong, the model says so and nothing is created.
