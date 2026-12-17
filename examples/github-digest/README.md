# GitHub activity digest

The one example on real services. GitHub's own MCP server reads four public repositories over the network, and the reference filesystem server writes the digest. Its times are in [docs/benchmarks.md](../../docs/benchmarks.md#on-a-real-service).

The task, as the agent was given it:

> Every morning, write a digest of yesterday's activity in four public GitHub repositories: nodejs/node, microsoft/TypeScript, vitejs/vite and anthropics/claude-code. Days are UTC. Write it with the files tools to a file named digest-YYYY-MM-DD.md, with yesterday's date, in the folder the files server allows. Write the file once. Start with the line `# GitHub digest YYYY-MM-DD`. Then one section per repository, in that order, headed `## owner/repo`. In each section: one line per release published yesterday, oldest first, `- release <tag>`; then one line per pull request merged yesterday, oldest merge first, `- #<number> <title> (@<author>)`. A section with neither has the single line `- nothing`.

[workflow.ts](workflow.ts) is the module compiled from one recorded run. The recording itself is not here: it holds other people's pull requests, word for word.

## Run it

Needs docker and a GitHub token. The server only reads public data, so any token works; a fine-grained one with read-only access to public repositories is enough.

```bash
cp examples/github-digest/byrote.config.json .
export GITHUB_TOKEN=$(gh auth token) DIGEST_DIR=$PWD/digests
mkdir -p digests
npx byrote record github-digest "Every morning, write a digest of yesterday's activity in …"
npx byrote compile github-digest --cron "0 7 * * *"
npx byrote verify github-digest && npx byrote approve github-digest
npx byrote run github-digest
```

## Two locks on writes

- GitHub's server starts with `--read-only` and only the `repos` and `pull_requests` tool groups, so it has no tool that writes.
- The policy in [byrote.config.json](byrote.config.json) denies every write by default and allows one: `files.write_file` to a path that ends in `digest-YYYY-MM-DD.md`.

The token goes to docker as `-e GITHUB_PERSONAL_ACCESS_TOKEN` with no value, so it is read from the environment and never appears in a command line, the config or a recording.
