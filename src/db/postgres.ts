import pg from "pg";
import type { Db, Row, Sql, SqlValue } from "./db.js";

const INT8 = 20;

export async function openPostgres(url: string): Promise<Db> {
  const pool = new pg.Pool({
    connectionString: url,
    max: 10,
    types: {
      // Epoch milliseconds and counts fit in a double; strings would leak into comparisons.
      getTypeParser: ((oid: number, format?: "text") =>
        oid === INT8 ? Number : pg.types.getTypeParser(oid, format)) as typeof pg.types.getTypeParser,
    },
  });
  // An idle client losing its connection must not crash the worker.
  pool.on("error", () => undefined);
  const wrap = (client: pg.Pool | pg.PoolClient): Sql => ({
    query: async (sql: string, params: SqlValue[] = []) => (await client.query(sql, params)).rows as Row[],
    exec: async (sql: string, params: SqlValue[] = []) => (await client.query(sql, params)).rowCount ?? 0,
  });
  return {
    dialect: "postgres",
    url,
    ...wrap(pool),
    async tx(fn) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn(wrap(client));
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
