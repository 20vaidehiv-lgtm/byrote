import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Db, Row, Sql, SqlValue } from "./db.js";

function loadDriver(): typeof import("node:sqlite") {
  // Node 22 prints an ExperimentalWarning on first import; it is noise in a CLI.
  const emit = process.emitWarning;
  process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
    if (!String(warning).includes("SQLite")) (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
  }) as typeof process.emitWarning;
  try {
    return createRequire(import.meta.url)("node:sqlite") as typeof import("node:sqlite");
  } finally {
    process.emitWarning = emit;
  }
}

export async function openSqlite(path: string): Promise<Db> {
  const { DatabaseSync: Database } = loadDriver();
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const raw = new Database(path);
  raw.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;");
  const direct = directSql(raw);

  // One connection: a transaction must not interleave with other callers' statements.
  let tail: Promise<unknown> = Promise.resolve();
  const exclusive = <T>(fn: () => Promise<T>): Promise<T> => {
    const next = tail.then(fn, fn);
    tail = next.catch(() => undefined);
    return next;
  };

  return {
    dialect: "sqlite",
    url: path,
    query: (sql, params) => exclusive(() => direct.query(sql, params)),
    exec: (sql, params) => exclusive(() => direct.exec(sql, params)),
    tx: (fn) =>
      exclusive(async () => {
        raw.exec("BEGIN IMMEDIATE");
        try {
          const result = await fn(direct);
          raw.exec("COMMIT");
          return result;
        } catch (error) {
          raw.exec("ROLLBACK");
          throw error;
        }
      }),
    close: () => exclusive(async () => raw.close()),
  };
}

function directSql(raw: DatabaseSync): Sql {
  const prepare = (sql: string, params: SqlValue[]) => ({
    statement: raw.prepare(sql.replace(/\$(\d+)/g, "?$1")),
    bound: params,
  });
  return {
    async query(sql, params = []) {
      const { statement, bound } = prepare(sql, params);
      return statement.all(...bound) as Row[];
    },
    async exec(sql, params = []) {
      const { statement, bound } = prepare(sql, params);
      return Number(statement.run(...bound).changes);
    },
  };
}
