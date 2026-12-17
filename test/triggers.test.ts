import { afterEach, describe, expect, it } from "vitest";
import { sign, Worker } from "./api.js";
import { activate, DATABASES, open, SOURCE, until, type Bench } from "./helpers.js";
import type { Trigger } from "../src/types.js";

const WITH_ITEM = SOURCE.replace("properties: {}", 'properties: { item: { type: "object" }, who: { type: "string", default: "nobody" } }');

describe.each(DATABASES)("triggers on %s", (database) => {
  let bench: Bench;
  const workers: Worker[] = [];
  afterEach(async () => {
    for (const worker of workers.splice(0)) await worker.stop();
    await bench.project.close();
  });
  const serve = async (trigger: Trigger, port?: number) => {
    bench = await open({ database });
    await activate(bench, WITH_ITEM, { trigger });
    const add = async () => {
      const worker = new Worker({ store: bench.project.store, runtime: await bench.project.runtime(), transport: await bench.project.tools(), config: bench.project.config, env: { HOOK_SECRET: "s3cret" } });
      workers.push(worker);
      return worker.start(port);
    };
    return { add, port: await add() };
  };
  const completed = () => bench.project.store.listRuns({ status: "completed" });

  it("cron fires once per slot, with two workers listening", async () => {
    const { add } = await serve({ type: "cron", schedule: "* * * * * *" });
    await add();
    await until(async () => (await completed()).length >= 2, "two slots");
    const runs = await completed();
    expect(new Set(runs.map((run) => run.now)).size).toBe(runs.length);
    expect(runs.every((run) => run.trigger === "cron" && run.now % 1000 === 0)).toBe(true);
  });

  it("poll starts one run per new item", async () => {
    const { add } = await serve({ type: "poll", tool: "shop.list", everySeconds: 0.1, itemsPath: "items", idPath: "id" });
    await add();
    await until(async () => (await completed()).length === 2, "the first two items");
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await completed()).toHaveLength(2);
    bench.world.items = [...bench.world.items, { id: "c", cents: 5 }];
    await until(async () => (await completed()).length === 3, "the new item");
    expect((await completed()).map((run) => (run.input as { item: { id: string } }).item.id).sort()).toEqual(["a", "b", "c"]);
  });

  it("a webhook needs a valid signature, and a retried delivery runs once", async () => {
    const { port } = await serve({ type: "webhook", path: "/hooks/sync", secretEnv: "HOOK_SECRET" }, 0);
    const body = JSON.stringify({ who: "acme" });
    const post = (headers: Record<string, string>, path = "/hooks/sync", payload = body) => fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers, body: payload });
    expect((await post({})).status).toBe(401);
    expect((await post({ "x-byrote-signature": sign("wrong", body) })).status).toBe(401);
    expect((await post({ "x-byrote-signature": sign("s3cret", body) }, "/hooks/other")).status).toBe(404);
    const bad = JSON.stringify({ who: 1 });
    expect((await post({ "x-byrote-signature": sign("s3cret", bad) }, undefined, bad)).status).toBe(422);
    const header = { "x-byrote-signature": sign("s3cret", body) };
    const first = await post(header);
    expect(first.status).toBe(202);
    expect(await (await post(header)).json()).toEqual(await first.json());
    await until(async () => (await completed()).length === 1, "the run");
    expect((await completed())[0]).toMatchObject({ trigger: "webhook", input: { who: "acme" } });
    expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200);
  });
});
