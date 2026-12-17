import type { SerializedError } from "../errors.js";
import type { StepKind } from "../types.js";

export type DriverName = "isolated-vm" | "quickjs";

export interface StartMessage {
  t: "start";
  driver: DriverName | "auto";
  js: string;
  input: string;
  now: number;
  seed: number;
  memoryMb: number;
  wallMs: number;
}
export type HostMessage = StartMessage | { t: "result"; id: number; ok: boolean; json: string };

export type ChildMessage =
  | { t: "ready"; driver: DriverName }
  | { t: "unavailable"; message: string }
  | { t: "call"; id: number; kind: StepKind; name: string; json: string }
  | { t: "log"; json: string }
  | { t: "done"; json: string }
  | { t: "fail"; error: SerializedError };

/** What a driver offers the child: strings in, strings out. No object ever crosses the boundary. */
export interface Isolate {
  /** Runs the bootstrap and the bundle. Messages from inside arrive on `onMessage` as JSON. */
  start(code: string, onMessage: (json: string) => void): Promise<void>;
  deliver(id: number, ok: boolean, json: string): void;
}
