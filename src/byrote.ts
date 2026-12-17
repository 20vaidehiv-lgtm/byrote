import { compile, type CompileOptions, type CompileResult } from "./compile/compile.js";
import { loadConfig, type Config, type LlmConfig } from "./config.js";
import { dbosEngine } from "./engine/dbos-lazy.js";
import { Runtime } from "./engine/runtime.js";
import { localEngine } from "./engine/sqlite.js";
import { ByroteError } from "./errors.js";
import { openProvider, type LlmProvider } from "./llm/provider.js";
import { connectServers, type ToolTransport } from "./mcp/transport.js";
import { record, type Confirm } from "./record/recorder.js";
import { readSession, sessionTrace } from "./record/import.js";
import { repair, type Repair } from "./repair/repair.js";
import { assertSandbox } from "./sandbox/host.js";
import { Store } from "./store.js";
import type { Approval, Trace, VerificationReport, WorkflowVersion } from "./types.js";
import { verify, type VerifyOptions } from "./verify/verify.js";
import { Worker, type WorkerEvent } from "./triggers/worker.js";

export interface OpenOptions {
  root?: string;
  config?: Partial<Config>;
  /** Use this agent or API for everything that needs a model, whatever the config says. */
  agent?: LlmConfig;
  /** Replace the model, e.g. in tests or to add a provider. */
  provider?: LlmProvider;
  /** Replace the MCP connection. Build one with `guarded()`, so the policy still applies. */
  transport?: ToolTransport;
}

/** One project: its config, its database, its tools. Everything the CLI does goes through this class. */
export class Byrote {
  private transport: Promise<ToolTransport> | null = null;
  private live: Promise<Runtime> | null = null;

  private constructor(readonly config: Config, readonly store: Store, private readonly options: OpenOptions) {}

  static async open(options: OpenOptions = {}): Promise<Byrote> {
    const config = { ...loadConfig(options.root), ...options.config };
    if (options.agent) config.llm = { compile: options.agent, step: options.agent, agent: options.agent };
    return new Byrote(config, await Store.open(config.database, config.tenant), options);
  }

  tools(): Promise<ToolTransport> {
    return (this.transport ??= this.options.transport ? Promise.resolve(this.options.transport) : connectServers(this.config));
  }

  provider(role: keyof Config["llm"]): Promise<LlmProvider> {
    return this.options.provider ? Promise.resolve(this.options.provider) : openProvider(this.config.llm[role]);
  }

  runtime(): Promise<Runtime> {
    return (this.live ??= (async () => {
      // Fail at boot, not halfway through a run, if nothing can isolate the script.
      await assertSandbox(this.config.sandbox.driver);
      const runtime = new Runtime({
        store: this.store,
        engine: this.store.db.dialect === "postgres" ? await dbosEngine({ databaseUrl: this.config.database, tenant: this.config.tenant }) : localEngine(),
        transport: await this.tools(),
        config: this.config,
        llm: { step: () => this.provider("step"), agent: () => this.provider("agent") },
      });
      await runtime.launch();
      return runtime;
    })());
  }

  async record(options: { name: string; task: string; confirm: Confirm } & Pick<Parameters<typeof record>[0], "onEvent" | "onCall">): Promise<Trace> {
    const trace = await record({ ...options, provider: await this.provider("agent"), transport: await this.tools(), config: this.config });
    if (!trace.calls.some((call) => call.error === undefined)) {
      throw new ByroteError("STATE", `the agent finished without one successful tool call, so there is nothing to compile. It said: ${trace.finalText.slice(0, 500)}`);
    }
    await this.store.saveTrace(trace);
    return trace;
  }

  /**
   * Experimental. Makes a recording from a Claude Code session file instead of running the agent again.
   * The recording still has to be compiled, verified and approved like any other.
   */
  async importSession(text: string, options: { name: string; task?: string; allowOtherTools?: boolean }): Promise<{ trace: Trace; dropped: string[] }> {
    const result = sessionTrace(readSession(text), (await this.tools()).tools(), options);
    if (!result.trace.calls.some((call) => call.error === undefined)) {
      throw new ByroteError("IMPORT_REFUSED", "every call in this session failed, so there is nothing to compile");
    }
    await this.store.saveTrace(result.trace);
    return result;
  }

  async compile(traceRef: string, options: Pick<CompileOptions, "name" | "trigger" | "maxTries" | "onProgress"> = {}): Promise<CompileResult> {
    const trace = await this.trace(traceRef);
    return compile({
      ...options, trace, provider: await this.provider("compile"), config: this.config, store: this.store,
      verify: async (version) => this.save(version, await verify({ version, trace, config: this.config, llm: () => this.provider("step") })),
    });
  }

  /** Checks a version and stores the verdict. `live` adds the dry run on real data. */
  async verify(workflow: string, options: { version?: number; live?: boolean } & Pick<VerifyOptions, "onCheck"> = {}): Promise<{ version: WorkflowVersion; report: VerificationReport; approvalId: string | null }> {
    const version = await this.version(workflow, options.version);
    const trace = await this.trace(version.traceId ?? "");
    const report = await verify({
      version, trace, config: this.config, llm: () => this.provider("step"),
      ...(options.live ? { live: await this.tools() } : {}),
      ...(options.onCheck ? { onCheck: options.onCheck } : {}),
    });
    await this.save(version, report);
    return { version, report, approvalId: report.status === "passed" ? await this.requestActivation(version, report) : null };
  }

  private async save(version: WorkflowVersion, report: VerificationReport): Promise<VerificationReport> {
    await this.store.saveVerification(version.workflow, version.version, report);
    return report;
  }

  /** Opens (or finds) the approval that stands between a verified version and production. */
  async requestActivation(version: WorkflowVersion, report: VerificationReport): Promise<string> {
    const existing = await this.store.listApprovals({ kind: "version", workflow: version.workflow, version: version.version });
    const open = existing.find((approval) => approval.status !== "rejected");
    if (open) return open.id;
    return this.store.createApproval({
      kind: "version", workflow: version.workflow, version: version.version, sig: version.hash,
      title: `Activate ${version.workflow} v${version.version}`, details: { hash: version.hash, writes: report.writes },
    });
  }

  /** Records a person's decision and applies it: activates a version, or wakes a run. */
  async decide(approvalId: string, decision: { approved: boolean; by: string; note?: string; response?: Parameters<Store["decide"]>[1]["response"] }): Promise<Approval> {
    const approval = await this.store.getApproval(approvalId);
    if (!approval) throw new ByroteError("NOT_FOUND", `approval ${approvalId} does not exist`);
    if (approval.kind !== "version") return (await this.runtime()).decide(approvalId, { ...decision });
    // Approving twice retries the activation, e.g. after a re-verification.
    const decided = approval.status === "approved" && decision.approved ? approval : await this.store.decide(approvalId, { ...decision });
    if (decided.status === "approved") {
      await this.store.activate(approval.workflow, approval.version);
      await this.store.resolveInvestigationsFor(approval.workflow, approval.version);
    }
    return decided;
  }

  async repair(investigationId: string, onProgress?: (message: string) => void): Promise<Repair & { approvalId: string }> {
    const result = await repair({
      store: this.store, investigationId, provider: await this.provider("compile"), transport: await this.tools(),
      verify: async (version, trace, regression) => this.save(version, await verify({ version, trace, config: this.config, llm: () => this.provider("step"), regression })),
      ...(onProgress ? { onProgress } : {}),
    });
    return { ...result, approvalId: await this.requestActivation(result.version, result.report) };
  }

  async worker(onEvent?: (event: WorkerEvent) => void): Promise<Worker> {
    return new Worker({ store: this.store, runtime: await this.runtime(), transport: await this.tools(), config: this.config, ...(onEvent ? { onEvent } : {}) });
  }

  async version(workflow: string, version?: number): Promise<WorkflowVersion> {
    const wanted = version ?? (await this.store.latestVersion(workflow));
    if (wanted === null) throw new ByroteError("NOT_FOUND", `there is no workflow called ${workflow}`);
    return this.store.getVersion(workflow, wanted);
  }

  async trace(ref: string): Promise<Trace> {
    const trace = await this.store.getTrace(ref);
    if (!trace) throw new ByroteError("NOT_FOUND", `there is no recording called ${ref}`);
    return trace;
  }

  async close(): Promise<void> {
    if (this.live) await (await this.live.catch(() => null))?.close();
    else if (this.transport) await (await this.transport.catch(() => null))?.close();
    await this.store.close();
  }
}
