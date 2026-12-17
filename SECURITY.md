# Security

## Reporting

Please do not open a public issue. Use [GitHub's private reporting](https://github.com/lowcodrAI/byrote/security/advisories/new) and include the version, what an attacker can do, and the smallest steps that show it.

You get an answer within three working days, and credit in the advisory if you want it.

## In scope

- Reaching a tool without a decision of `authorize()`, or with other arguments than the ones approved
- Escaping the sandbox, or reading anything of the host from a script
- Making a run repeat a write
- Activating a version that was not verified or not approved
- Reading or changing another tenant's rows
- Forging or replaying a webhook

## Known limits, not vulnerabilities

The [threat model](docs/threat-model.md#where-it-stops) lists them. The main one: an agent with a shell under the same OS user as byrote can edit the database. Approvals are only a boundary if they live where the agent cannot reach them.

## Supported versions

The latest minor release.
