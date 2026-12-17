import { createRequire } from "node:module";
import type { DriverName, Isolate } from "./protocol.js";

/** GHSA-864f-rcv7-6rh4: isolates before 6.2.0, and 7.0.0, can be escaped. */
export function isolatedVmIsSafe(version: string): boolean {
  const [major = 0, minor = 0, patch = 0] = version.split(".").map((part) => Number.parseInt(part, 10));
  return major === 6 ? minor >= 2 : major === 7 ? minor > 0 || patch >= 1 : major > 7;
}

export async function openIsolate(want: DriverName | "auto", memoryMb: number, wallMs: number): Promise<{ driver: DriverName; isolate: Isolate }> {
  const reasons: string[] = [];
  if (want !== "quickjs") {
    try {
      return { driver: "isolated-vm", isolate: openIsolatedVm(memoryMb, wallMs) };
    } catch (error) {
      reasons.push(`isolated-vm: ${(error as Error).message.split("\n")[0]}`);
    }
  }
  if (want !== "isolated-vm") {
    try {
      return { driver: "quickjs", isolate: await openQuickJs(memoryMb, wallMs) };
    } catch (error) {
      reasons.push(`quickjs: ${(error as Error).message.split("\n")[0]}`);
    }
  }
  // There is deliberately no node:vm fallback: it is not a security boundary.
  throw new Error(reasons.join("; "));
}

function openIsolatedVm(memoryMb: number, wallMs: number): Isolate {
  const require = createRequire(import.meta.url);
  const { version } = require("isolated-vm/package.json") as { version: string };
  if (!isolatedVmIsSafe(version)) throw new Error(`version ${version} has a known escape (GHSA-864f-rcv7-6rh4); 6.2.0 or newer is required`);
  const ivm = require("isolated-vm") as typeof import("isolated-vm");
  const isolate = new ivm.Isolate({ memoryLimit: Math.max(8, memoryMb) });
  const context = isolate.createContextSync();
  let deliver: import("isolated-vm").Reference<(id: number, ok: boolean, json: string) => void>;
  return {
    async start(code, onMessage) {
      // A Callback copies primitives. No Reference is ever handed to the isolate.
      context.global.setSync("__send", new ivm.Callback((json: string) => onMessage(String(json))));
      const script = isolate.compileScriptSync(`${code}\n//# sourceURL=workflow.js`);
      script.runSync(context, { timeout: wallMs });
      deliver = context.global.getSync("__deliver", { reference: true }) as typeof deliver;
      context.evalSync("delete globalThis.__deliver");
    },
    deliver(id, ok, json) {
      deliver.applySync(undefined, [id, ok, json], { timeout: wallMs });
    },
  };
}

async function openQuickJs(memoryMb: number, wallMs: number): Promise<Isolate> {
  const { getQuickJS } = await import("quickjs-emscripten");
  const runtime = (await getQuickJS()).newRuntime();
  runtime.setMemoryLimit(memoryMb * 1024 * 1024);
  runtime.setMaxStackSize(512 * 1024);
  const deadline = Date.now() + wallMs;
  runtime.setInterruptHandler(() => Date.now() > deadline);
  const vm = runtime.newContext();
  let deliver: ReturnType<typeof vm.getProp>;

  const drain = () => {
    const result = runtime.executePendingJobs();
    if (result.error) {
      const error = vm.dump(result.error) as { message?: string };
      result.error.dispose();
      throw new Error(error?.message ?? "job failed");
    }
  };
  const unwrap = (result: ReturnType<typeof vm.evalCode>) => {
    if (result.error) {
      const error = vm.dump(result.error) as { message?: string };
      result.error.dispose();
      throw new Error(error?.message ?? String(error));
    }
    result.value.dispose();
  };
  return {
    async start(code, onMessage) {
      const send = vm.newFunction("send", (json) => onMessage(vm.getString(json)));
      vm.setProp(vm.global, "__send", send);
      send.dispose();
      unwrap(vm.evalCode(code, "workflow.js"));
      deliver = vm.getProp(vm.global, "__deliver");
      unwrap(vm.evalCode("delete globalThis.__deliver"));
      drain();
    },
    deliver(id, ok, json) {
      const args = [vm.newNumber(id), ok ? vm.true : vm.false, vm.newString(json)];
      unwrap(vm.callFunction(deliver, vm.undefined, ...args));
      args.forEach((arg) => arg.dispose());
      drain();
    },
  };
}
