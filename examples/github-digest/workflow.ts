export const inputSchema = {
  type: "object",
  properties: {
    repositories: {
      type: "array",
      items: { type: "string" },
      default: ["nodejs/node", "microsoft/TypeScript", "vitejs/vite", "anthropics/claude-code"],
      description: "Repositories to cover, as owner/repo, in the order their sections appear in the digest.",
    },
    releasesPerPage: {
      type: "number",
      default: 20,
      description: "How many recent releases to fetch per repository.",
    },
  },
  additionalProperties: false,
} as const;

/** The UTC calendar day before `now`, as YYYY-MM-DD. */
function yesterdayUtc(now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  return d.toISOString().slice(0, 10);
}

function splitRepo(fullName: string): { owner: string; repo: string } {
  const parts = fullName.split("/");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Repository "${fullName}" is not in owner/repo form`);
  }
  return { owner: parts[0], repo: parts[1] };
}

/** First directory listed by files.list_allowed_directories. */
function firstAllowedDirectory(content: string): string {
  const dir = content
    .split("\n")
    .map((l) => l.trim())
    .find((l) => l.startsWith("/"));
  if (!dir) throw new Error(`No allowed directory found in: ${content}`);
  return dir.replace(/\/+$/, "");
}

function byTime<T>(key: (x: T) => string) {
  return (a: T, b: T) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0);
}

export default async function run(input: InputOf<typeof inputSchema>, { tools }: WorkflowContext) {
  const day = yesterdayUtc(new Date());
  const allowed = await tools.files.list_allowed_directories({});
  const dir = firstAllowedDirectory(allowed.content);

  const sections: string[] = [];
  for (const fullName of input.repositories) {
    const { owner, repo } = splitRepo(fullName);

    const prs = await tools.github.search_pull_requests({
      fields: ["number", "title", "user", "closed_at", "pull_request"],
      owner,
      perPage: 100,
      query: `is:merged merged:${day}`,
      repo,
    });
    if (prs.incomplete_results || prs.total_count > prs.items.length) {
      throw new Error(`${fullName}: ${prs.total_count} merged PRs on ${day}, but only ${prs.items.length} returned in one page`);
    }

    const releases = await tools.github.list_releases({
      fields: ["tag_name", "published_at", "draft"],
      owner,
      perPage: input.releasesPerPage,
      repo,
    });
    // If even the last release on the page is from yesterday or later, older ones from yesterday may be cut off.
    if (releases.length >= input.releasesPerPage && releases.every((r) => (r.published_at ?? "").slice(0, 10) >= day)) {
      throw new Error(`${fullName}: all ${releases.length} fetched releases are from ${day} or later; some may be missing`);
    }

    const releaseLines = releases
      .filter((r) => !r.draft && r.published_at && r.published_at.slice(0, 10) === day)
      .sort(byTime((r) => r.published_at))
      .map((r) => `- release ${r.tag_name}`);

    const prLines = prs.items
      .map((p) => ({ ...p, mergedAt: p.pull_request?.merged_at ?? p.closed_at }))
      .filter((p) => p.mergedAt && p.mergedAt.slice(0, 10) === day)
      .sort(byTime((p) => p.mergedAt))
      .map((p) => `- #${p.number} ${p.title} (@${p.user?.login})`);

    const lines = [...releaseLines, ...prLines];
    sections.push([`## ${fullName}`, ...(lines.length ? lines : ["- nothing"])].join("\n"));
  }

  const content = [`# GitHub digest ${day}`, ...sections].join("\n\n") + "\n";
  await tools.files.write_file({ path: `${dir}/digest-${day}.md`, content });
}
