import { newId, sha256, canonical } from "./canonical.js";
import { openDb, type Db, type Row, type Sql, type SqlValue } from "./db/db.js";
import { ByroteError, type SerializedError } from "./errors.js";
import type {
  Approval, ApprovalKind, Envelope, Investigation, Json, Run, RunStatus, Step, Trace, VerificationReport, WorkflowVersion,
} from "./types.js";

const enc = (value: unknown): string => JSON.stringify(value ?? null);
const dec = <T>(value: SqlValue | undefined): T => (value == null ? null : JSON.parse(String(value))) as T;

/** What a version's hash covers: the code a person approved and the envelope it runs in. */
export const bundleHash = (source: string, js: string, envelope: Envelope): string =>
  sha256(canonical({ source, js, envelope }));

/**
 * All persistence. A Store is bound to one tenant at construction and every statement
 * filters on it, so there is no method that can read across tenants.
 */
export class Store {
  constructor(readonly db: Db, readonly tenant: string) {}

  static async open(url: string, tenant: string): Promise<Store> {
    return new Store(await openDb(url), tenant);
  }

  close(): Promise<void> {
    return this.db.close();
  }

  // ── traces ────────────────────────────────────────────────────────────────

  async saveTrace(trace: Trace): Promise<void> {
    await this.db.exec(`INSERT INTO br_traces (tenant_id, id, name, body, created_at) VALUES ($1, $2, $3, $4, $5)`, [
      this.tenant, trace.id, trace.name, enc(trace), trace.startedAt,
    ]);
  }

  /** By id, or the latest trace recorded under a name. */
  async getTrace(ref: string): Promise<Trace | null> {
    const [row] = await this.db.query(
      `SELECT body FROM br_traces WHERE tenant_id = $1 AND (id = $2 OR name = $2) ORDER BY created_at DESC LIMIT 1`,
      [this.tenant, ref],
    );
    return row ? dec<Trace>(row.body) : null;
  }

  // ── workflows & versions ──────────────────────────────────────────────────

  async createVersion(input: Omit<WorkflowVersion, "version" | "hash" | "createdAt">): Promise<WorkflowVersion> {
    const hash = bundleHash(input.source, input.js, input.envelope);
    const createdAt = Date.now();
    const version = await this.db.tx(async (sql) => {
      await sql.exec(
        `INSERT INTO br_workflows (tenant_id, name, created_at) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, name) DO NOTHING`,
        [this.tenant, input.workflow, createdAt],
      );
      // Lock the parent row so two compilers cannot pick the same number.
      await sql.exec(`UPDATE br_workflows SET created_at = created_at WHERE tenant_id = $1 AND name = $2`, [this.tenant, input.workflow]);
      const [row] = await sql.query(
        `SELECT COALESCE(MAX(version), 0) + 1 AS next FROM br_versions WHERE tenant_id = $1 AND workflow = $2`,
        [this.tenant, input.workflow],
      );
      const next = Number(row!.next);
      await sql.exec(
        `INSERT INTO br_versions (tenant_id, workflow, version, hash, source, js, envelope, trace_id, parent_version, generated_by, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [this.tenant, input.workflow, next, hash, input.source, input.js, enc(input.envelope), input.traceId, input.parentVersion, input.generatedBy, createdAt],
      );
      return next;
    });
    return { ...input, version, hash, createdAt };
  }

  /** Loads a bundle and re-hashes it. Tampered code never reaches the sandbox. */
  async getVersion(workflow: string, version: number): Promise<WorkflowVersion> {
    const [row] = await this.db.query(`SELECT * FROM br_versions WHERE tenant_id = $1 AND workflow = $2 AND version = $3`, [
      this.tenant, workflow, version,
    ]);
    if (!row) throw new ByroteError("NOT_FOUND", `${workflow} v${version} does not exist`);
    const found: WorkflowVersion = {
      workflow: String(row.workflow),
      version: Number(row.version),
      hash: String(row.hash),
      source: String(row.source),
      js: String(row.js),
      envelope: dec<Envelope>(row.envelope),
      traceId: row.trace_id as string | null,
      parentVersion: row.parent_version as number | null,
      generatedBy: String(row.generated_by),
      createdAt: Number(row.created_at),
    };
    const actual = bundleHash(found.source, found.js, found.envelope);
    if (actual !== found.hash) {
      throw new ByroteError("INTEGRITY", `${workflow} v${version} does not match its content hash`, { expected: found.hash, actual });
    }
    return found;
  }

  async latestVersion(workflow: string): Promise<number | null> {
    const [row] = await this.db.query(`SELECT MAX(version) AS v FROM br_versions WHERE tenant_id = $1 AND workflow = $2`, [this.tenant, workflow]);
    return row?.v == null ? null : Number(row.v);
  }

  async activeVersion(workflow: string): Promise<number | null> {
    const [row] = await this.db.query(`SELECT active_version AS v FROM br_workflows WHERE tenant_id = $1 AND name = $2`, [this.tenant, workflow]);
    return row?.v == null ? null : Number(row.v);
  }

  async listWorkflows(): Promise<{ name: string; activeVersion: number | null; latestVersion: number | null; exposed: boolean; runs: number }[]> {
    const rows = await this.db.query(
      `SELECT w.name, w.active_version, w.exposed,
         (SELECT MAX(version) FROM br_versions v WHERE v.tenant_id = w.tenant_id AND v.workflow = w.name) AS latest,
         (SELECT COUNT(*) FROM br_runs r WHERE r.tenant_id = w.tenant_id AND r.workflow = w.name) AS runs
       FROM br_workflows w WHERE w.tenant_id = $1 ORDER BY w.name`,
      [this.tenant],
    );
    return rows.map((row) => ({
      name: String(row.name),
      activeVersion: row.active_version as number | null,
      latestVersion: row.latest as number | null,
      exposed: Number(row.exposed) === 1,
      runs: Number(row.runs),
    }));
  }

  /** Whether agents may call this workflow as an MCP tool. A person's choice, off by default. */
  async setExposed(workflow: string, exposed: boolean): Promise<void> {
    const changed = await this.db.exec(`UPDATE br_workflows SET exposed = $3 WHERE tenant_id = $1 AND name = $2`, [this.tenant, workflow, exposed ? 1 : 0]);
    if (changed === 0) throw new ByroteError("NOT_FOUND", `there is no workflow called ${workflow}`);
  }

  async saveVerification(workflow: string, version: number, report: VerificationReport): Promise<void> {
    await this.db.exec(
      `INSERT INTO br_verifications (tenant_id, id, workflow, version, hash, status, report, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [this.tenant, newId("vrf"), workflow, version, report.hash, report.status, enc(report), Date.now()],
    );
  }

  async latestVerification(workflow: string, version: number): Promise<VerificationReport | null> {
    const [row] = await this.db.query(
      `SELECT report FROM br_verifications WHERE tenant_id = $1 AND workflow = $2 AND version = $3 ORDER BY created_at DESC, id DESC LIMIT 1`,
      [this.tenant, workflow, version],
    );
    return row ? dec<VerificationReport>(row.report) : null;
  }

  /**
   * The only way a version becomes active. Both locks are checked inside one transaction:
   * the latest verification of this exact hash passed, and a person approved this exact hash.
   */
  async activate(workflow: string, version: number): Promise<void> {
    const bundle = await this.getVersion(workflow, version);
    await this.db.tx(async (sql) => {
      const [verification] = await sql.query(
        `SELECT status, hash FROM br_verifications WHERE tenant_id = $1 AND workflow = $2 AND version = $3 ORDER BY created_at DESC, id DESC LIMIT 1`,
        [this.tenant, workflow, version],
      );
      if (verification?.status !== "passed" || verification.hash !== bundle.hash) {
        throw new ByroteError("STATE", `${workflow} v${version} has not passed verification`);
      }
      const [approval] = await sql.query(
        `SELECT decided_by FROM br_approvals WHERE tenant_id = $1 AND kind = 'version' AND workflow = $2 AND version = $3 AND sig = $4 AND status = 'approved' LIMIT 1`,
        [this.tenant, workflow, version, bundle.hash],
      );
      if (!approval?.decided_by) throw new ByroteError("STATE", `${workflow} v${version} has not been approved by a person`);
      await sql.exec(`UPDATE br_workflows SET active_version = $3 WHERE tenant_id = $1 AND name = $2`, [this.tenant, workflow, version]);
    });
  }

  // ── approvals ─────────────────────────────────────────────────────────────

  async createApproval(
    input: { kind: ApprovalKind; workflow: string; version: number; runId?: string; seq?: number; sig: string; title: string; details: Json },
    sql: Sql = this.db,
  ): Promise<string> {
    const id = newId("apr");
    await sql.exec(
      `INSERT INTO br_approvals (tenant_id, id, kind, workflow, version, run_id, seq, sig, title, details, status, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'pending', $11)`,
      [this.tenant, id, input.kind, input.workflow, input.version, input.runId ?? null, input.seq ?? null, input.sig, input.title, enc(input.details), Date.now()],
    );
    return id;
  }

  async getApproval(id: string): Promise<Approval | null> {
    const [row] = await this.db.query(`SELECT * FROM br_approvals WHERE tenant_id = $1 AND id = $2`, [this.tenant, id]);
    return row ? toApproval(row) : null;
  }

  async listApprovals(filter: { status?: Approval["status"]; workflow?: string; version?: number; kind?: ApprovalKind } = {}): Promise<Approval[]> {
    const { where, params } = this.where({ status: filter.status, workflow: filter.workflow, version: filter.version, kind: filter.kind });
    return (await this.db.query(`SELECT * FROM br_approvals ${where} ORDER BY created_at`, params)).map(toApproval);
  }

  /** First decision wins; a decided approval cannot be changed. */
  async decide(id: string, decision: { approved: boolean; by: string; note?: string; response?: Json }): Promise<Approval> {
    if (!decision.by.trim()) throw new ByroteError("STATE", "an approval needs the name of the person deciding");
    const changed = await this.db.exec(
      `UPDATE br_approvals SET status = $3, decided_by = $4, note = $5, response = $6, decided_at = $7 WHERE tenant_id = $1 AND id = $2 AND status = 'pending'`,
      [this.tenant, id, decision.approved ? "approved" : "rejected", decision.by, decision.note ?? null, enc(decision.response), Date.now()],
    );
    const approval = await this.getApproval(id);
    if (!approval) throw new ByroteError("NOT_FOUND", `approval ${id} does not exist`);
    if (changed === 0) throw new ByroteError("STATE", `approval ${id} was already ${approval.status} by ${approval.decidedBy}`);
    return approval;
  }

  // ── runs ──────────────────────────────────────────────────────────────────

  /** Pins the run to a version for life. A repeated dedupe key returns the original run. */
  async createRun(input: { workflow: string; version: number; trigger: string; input: Json; dedupeKey?: string; now?: number }): Promise<{ run: Run; created: boolean }> {
    const id = newId("run");
    const createdAt = Date.now();
    const inserted = await this.db.exec(
      `INSERT INTO br_runs (tenant_id, id, workflow, version, status, trigger_kind, dedupe_key, input, script_now, created_at)
       VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8, $9) ON CONFLICT DO NOTHING`,
      [this.tenant, id, input.workflow, input.version, input.trigger, input.dedupeKey ?? null, enc(input.input), input.now ?? createdAt, createdAt],
    );
    if (inserted === 1) return { run: (await this.getRun(id))!, created: true };
    const [row] = await this.db.query(`SELECT * FROM br_runs WHERE tenant_id = $1 AND workflow = $2 AND dedupe_key = $3`, [
      this.tenant, input.workflow, input.dedupeKey ?? null,
    ]);
    return { run: toRun(row!), created: false };
  }

  async getRun(id: string): Promise<Run | null> {
    const [row] = await this.db.query(`SELECT * FROM br_runs WHERE tenant_id = $1 AND id = $2`, [this.tenant, id]);
    return row ? toRun(row) : null;
  }

  async listRuns(filter: { workflow?: string; status?: RunStatus; limit?: number } = {}): Promise<Run[]> {
    const { where, params } = this.where({ workflow: filter.workflow, status: filter.status });
    return (await this.db.query(`SELECT * FROM br_runs ${where} ORDER BY created_at DESC, id LIMIT ${Math.trunc(filter.limit ?? 50)}`, params)).map(toRun);
  }

  /** Compare-and-set lease: one process executes a run at a time. */
  async acquireLease(runId: string, owner: string, ttlMs: number): Promise<boolean> {
    const now = Date.now();
    const changed = await this.db.exec(
      `UPDATE br_runs SET lease_owner = $3, lease_until = $4, status = 'running', started_at = COALESCE(started_at, $5), attempts = attempts + 1
       WHERE tenant_id = $1 AND id = $2 AND status IN ('pending', 'running', 'waiting') AND (lease_owner IS NULL OR lease_until < $5)`,
      [this.tenant, runId, owner, now + ttlMs, now],
    );
    return changed === 1;
  }

  async renewLease(runId: string, owner: string, ttlMs: number): Promise<boolean> {
    return (await this.db.exec(`UPDATE br_runs SET lease_until = $4 WHERE tenant_id = $1 AND id = $2 AND lease_owner = $3`, [
      this.tenant, runId, owner, Date.now() + ttlMs,
    ])) === 1;
  }

  async leaseOwner(runId: string): Promise<string | null> {
    const [row] = await this.db.query(`SELECT lease_owner FROM br_runs WHERE tenant_id = $1 AND id = $2`, [this.tenant, runId]);
    return (row?.lease_owner as string | null) ?? null;
  }

  async breakLease(runId: string, owner: string): Promise<void> {
    await this.db.exec(`UPDATE br_runs SET lease_owner = NULL, lease_until = NULL WHERE tenant_id = $1 AND id = $2 AND lease_owner = $3`, [this.tenant, runId, owner]);
  }

  async settleRun(
    runId: string, owner: string, result: { status: RunStatus; output?: Json; error?: SerializedError; activeMs: number },
  ): Promise<boolean> {
    const ended = result.status === "completed" || result.status === "failed" ? Date.now() : null;
    return (await this.db.exec(
      `UPDATE br_runs SET status = $4, output = $5, error = $6, ended_at = $7, active_ms = active_ms + $8, lease_owner = NULL, lease_until = NULL
       WHERE tenant_id = $1 AND id = $2 AND lease_owner = $3`,
      [this.tenant, runId, owner, result.status, result.output === undefined ? null : enc(result.output), result.error ? enc(result.error) : null, ended, Math.round(result.activeMs)],
    )) === 1;
  }

  /** What a person waited for: set by a command that launched, ran and waited for this run in one process. */
  async noteProcessTime(runId: string, processMs: number): Promise<void> {
    await this.db.exec(`UPDATE br_runs SET process_ms = $3 WHERE tenant_id = $1 AND id = $2 AND status = 'completed'`, [this.tenant, runId, Math.round(processMs)]);
  }

  /** Runs whose executor died, and runs whose approval has been decided since. */
  async runnable(): Promise<{ id: string; reason: "pending" | "orphaned" | "decided" }[]> {
    const rows = await this.db.query(
      `SELECT r.id, r.status FROM br_runs r WHERE r.tenant_id = $1 AND (
         r.status = 'pending'
         OR (r.status = 'running' AND (r.lease_owner IS NULL OR r.lease_until < $2))
         OR (r.status = 'waiting' AND NOT EXISTS (
           SELECT 1 FROM br_approvals a WHERE a.tenant_id = r.tenant_id AND a.run_id = r.id AND a.status = 'pending')))
       ORDER BY r.created_at LIMIT 100`,
      [this.tenant, Date.now()],
    );
    return rows.map((row) => ({
      id: String(row.id),
      reason: row.status === "pending" ? "pending" : row.status === "running" ? "orphaned" : "decided",
    }));
  }

  // ── journal ───────────────────────────────────────────────────────────────

  async getStep(runId: string, seq: number): Promise<Step | null> {
    const [row] = await this.db.query(`SELECT * FROM br_steps WHERE tenant_id = $1 AND run_id = $2 AND seq = $3`, [this.tenant, runId, seq]);
    return row ? toStep(row) : null;
  }

  async listSteps(runId: string): Promise<Step[]> {
    return (await this.db.query(`SELECT * FROM br_steps WHERE tenant_id = $1 AND run_id = $2 ORDER BY seq`, [this.tenant, runId])).map(toStep);
  }

  /** Inserting is the fence: two executors cannot both open the same step. */
  async openStep(
    step: Pick<Step, "runId" | "seq" | "kind" | "name" | "sig" | "effect" | "status" | "input"> & { approvalId?: string | null; error?: SerializedError },
    sql: Sql = this.db,
  ): Promise<void> {
    const now = Date.now();
    await sql.exec(
      `INSERT INTO br_steps (tenant_id, run_id, seq, kind, name, sig, effect, status, input, approval_id, error, started_at, ended_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [this.tenant, step.runId, step.seq, step.kind, step.name, step.sig, step.effect, step.status, enc(step.input), step.approvalId ?? null,
        step.error ? enc(step.error) : null, now, step.status === "error" ? now : null],
    );
  }

  async moveStep(
    runId: string, seq: number, from: Step["status"],
    to: { status: Step["status"]; output?: Json; error?: SerializedError; approvalId?: string; usage?: { inputTokens: number; outputTokens: number; costUsd: number | null } },
    sql: Sql = this.db,
  ): Promise<void> {
    const ended = to.status === "done" || to.status === "error" ? Date.now() : null;
    const changed = await sql.exec(
      `UPDATE br_steps SET status = $5, output = $6, error = $7, approval_id = COALESCE($8, approval_id), ended_at = $9,
         started_at = CASE WHEN $5 = 'intent' THEN $13 ELSE started_at END,
         input_tokens = input_tokens + $10, output_tokens = output_tokens + $11, cost_usd = cost_usd + $12
       WHERE tenant_id = $1 AND run_id = $2 AND seq = $3 AND status = $4`,
      [this.tenant, runId, seq, from, to.status, to.output === undefined ? null : enc(to.output), to.error ? enc(to.error) : null, to.approvalId ?? null,
        ended, to.usage?.inputTokens ?? 0, to.usage?.outputTokens ?? 0, to.usage ? to.usage.costUsd : 0, Date.now()],
    );
    if (changed !== 1) throw new ByroteError("STATE", `step ${runId}#${seq} is no longer ${from}: another executor holds this run`);
  }

  // ── investigations ────────────────────────────────────────────────────────

  /** One open investigation per workflow + step + error class, however many runs hit it. */
  async recordFailure(run: Run, step: string, error: SerializedError): Promise<Investigation> {
    const now = Date.now();
    return this.db.tx(async (sql) => {
      await sql.exec(
        `INSERT INTO br_investigations (tenant_id, id, workflow, step, error_code, status, occurrences, first_run_id, last_run_id, last_version, message, first_seen, last_seen)
         VALUES ($1, $2, $3, $4, $5, 'open', 1, $6, $6, $7, $8, $9, $9)
         ON CONFLICT (tenant_id, workflow, step, error_code) WHERE status IN ('open', 'proposed')
         DO UPDATE SET occurrences = br_investigations.occurrences + 1, last_run_id = excluded.last_run_id,
           last_version = excluded.last_version, message = excluded.message, last_seen = excluded.last_seen`,
        [this.tenant, newId("inv"), run.workflow, step, error.code, run.id, run.version, error.message.slice(0, 2000), now],
      );
      const [row] = await sql.query(
        `SELECT * FROM br_investigations WHERE tenant_id = $1 AND workflow = $2 AND step = $3 AND error_code = $4 AND status IN ('open', 'proposed')`,
        [this.tenant, run.workflow, step, error.code],
      );
      return toInvestigation(row!);
    });
  }

  async getInvestigation(id: string): Promise<Investigation | null> {
    const [row] = await this.db.query(`SELECT * FROM br_investigations WHERE tenant_id = $1 AND id = $2`, [this.tenant, id]);
    return row ? toInvestigation(row) : null;
  }

  async listInvestigations(filter: { workflow?: string; status?: Investigation["status"] } = {}): Promise<Investigation[]> {
    const { where, params } = this.where({ workflow: filter.workflow, status: filter.status });
    return (await this.db.query(`SELECT * FROM br_investigations ${where} ORDER BY last_seen DESC`, params)).map(toInvestigation);
  }

  async updateInvestigation(id: string, change: { status: Investigation["status"]; proposedVersion?: number }): Promise<void> {
    await this.db.exec(`UPDATE br_investigations SET status = $3, proposed_version = COALESCE($4, proposed_version) WHERE tenant_id = $1 AND id = $2`, [
      this.tenant, id, change.status, change.proposedVersion ?? null,
    ]);
  }

  async resolveInvestigationsFor(workflow: string, version: number): Promise<void> {
    await this.db.exec(
      `UPDATE br_investigations SET status = 'resolved' WHERE tenant_id = $1 AND workflow = $2 AND proposed_version = $3 AND status = 'proposed'`,
      [this.tenant, workflow, version],
    );
  }

  // ── triggers & retention ──────────────────────────────────────────────────

  async hasSeen(workflow: string, key: string): Promise<boolean> {
    return (await this.db.query(`SELECT 1 AS yes FROM br_trigger_seen WHERE tenant_id = $1 AND workflow = $2 AND item_key = $3`, [this.tenant, workflow, key])).length > 0;
  }

  /** Seeing an item again refreshes it, so retention never re-arms one that is still listed. */
  async markSeen(workflow: string, key: string): Promise<void> {
    await this.db.exec(
      `INSERT INTO br_trigger_seen (tenant_id, workflow, item_key, seen_at) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, workflow, item_key) DO UPDATE SET seen_at = excluded.seen_at`,
      [this.tenant, workflow, key, Date.now()],
    );
  }

  /**
   * Deletes finished runs, their journal and decided run approvals, and traces no version
   * refers to. Versions, verifications and version approvals are the audit trail: kept.
   */
  async prune(olderThanDays: number): Promise<{ runs: number; steps: number; traces: number }> {
    const cutoff = Date.now() - olderThanDays * 86_400_000;
    const old = `SELECT id FROM br_runs WHERE tenant_id = $1 AND status IN ('completed', 'failed') AND ended_at < $2`;
    return this.db.tx(async (sql) => {
      const args = [this.tenant, cutoff];
      const steps = await sql.exec(`DELETE FROM br_steps WHERE tenant_id = $1 AND run_id IN (${old})`, args);
      await sql.exec(`DELETE FROM br_approvals WHERE tenant_id = $1 AND run_id IN (${old})`, args);
      const runs = await sql.exec(`DELETE FROM br_runs WHERE tenant_id = $1 AND status IN ('completed', 'failed') AND ended_at < $2`, args);
      const traces = await sql.exec(
        `DELETE FROM br_traces WHERE tenant_id = $1 AND created_at < $2
           AND id NOT IN (SELECT trace_id FROM br_versions WHERE tenant_id = $1 AND trace_id IS NOT NULL)`, args);
      await sql.exec(`DELETE FROM br_trigger_seen WHERE tenant_id = $1 AND seen_at < $2`, args);
      return { runs, steps, traces };
    });
  }

  private where(filter: Record<string, SqlValue | undefined>): { where: string; params: SqlValue[] } {
    const params: SqlValue[] = [this.tenant];
    const clauses = ["tenant_id = $1"];
    for (const [column, value] of Object.entries(filter)) {
      if (value === undefined) continue;
      params.push(value);
      clauses.push(`${column} = $${params.length}`);
    }
    return { where: `WHERE ${clauses.join(" AND ")}`, params };
  }
}

const toRun = (row: Row): Run => ({
  id: String(row.id),
  workflow: String(row.workflow),
  version: Number(row.version),
  status: row.status as RunStatus,
  trigger: String(row.trigger_kind),
  input: dec(row.input),
  output: dec(row.output),
  error: dec(row.error),
  now: Number(row.script_now),
  createdAt: Number(row.created_at),
  startedAt: row.started_at as number | null,
  endedAt: row.ended_at as number | null,
  activeMs: Number(row.active_ms),
  processMs: row.process_ms === null || row.process_ms === undefined ? null : Number(row.process_ms),
  attempts: Number(row.attempts),
});

const toStep = (row: Row): Step => ({
  runId: String(row.run_id),
  seq: Number(row.seq),
  kind: row.kind as Step["kind"],
  name: String(row.name),
  sig: String(row.sig),
  effect: row.effect as Step["effect"],
  status: row.status as Step["status"],
  input: dec(row.input),
  output: dec(row.output),
  error: dec(row.error),
  approvalId: row.approval_id as string | null,
  startedAt: Number(row.started_at),
  endedAt: row.ended_at as number | null,
  inputTokens: Number(row.input_tokens),
  outputTokens: Number(row.output_tokens),
  costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
});

const toApproval = (row: Row): Approval => ({
  id: String(row.id),
  kind: row.kind as ApprovalKind,
  workflow: String(row.workflow),
  version: Number(row.version),
  runId: row.run_id as string | null,
  seq: row.seq as number | null,
  sig: String(row.sig),
  title: String(row.title),
  details: dec(row.details),
  status: row.status as Approval["status"],
  decidedBy: row.decided_by as string | null,
  note: row.note as string | null,
  response: dec(row.response),
  createdAt: Number(row.created_at),
  decidedAt: row.decided_at as number | null,
});

const toInvestigation = (row: Row): Investigation => ({
  id: String(row.id),
  workflow: String(row.workflow),
  step: String(row.step),
  errorCode: String(row.error_code),
  status: row.status as Investigation["status"],
  count: Number(row.occurrences),
  firstRunId: String(row.first_run_id),
  lastRunId: String(row.last_run_id),
  lastVersion: Number(row.last_version),
  message: String(row.message),
  proposedVersion: row.proposed_version as number | null,
  firstSeen: Number(row.first_seen),
  lastSeen: Number(row.last_seen),
});
