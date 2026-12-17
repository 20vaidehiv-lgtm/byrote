export type SqlValue = string | number | null;
export type Row = Record<string, SqlValue>;

/** The whole database surface: one SQL dialect subset, `$1` placeholders, two drivers. */
export interface Sql {
  query(sql: string, params?: SqlValue[]): Promise<Row[]>;
  /** Rows affected. Used for compare-and-set updates. */
  exec(sql: string, params?: SqlValue[]): Promise<number>;
}

export interface Db extends Sql {
  readonly dialect: "sqlite" | "postgres";
  readonly url: string;
  tx<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export async function openDb(url: string): Promise<Db> {
  const { ADDED_COLUMNS, SCHEMA, IMMUTABILITY } = await import("./schema.js");
  const db = /^postgres(ql)?:\/\//.test(url)
    ? await (await import("./postgres.js")).openPostgres(url)
    : await (await import("./sqlite.js")).openSqlite(url.replace(/^sqlite:/, ""));
  await db.tx(async (sql) => {
    // Two processes may boot against an empty Postgres at the same time.
    if (db.dialect === "postgres") await sql.query("SELECT pg_advisory_xact_lock(727274)");
    for (const statement of [...SCHEMA, ...IMMUTABILITY[db.dialect]]) await sql.exec(statement);
    for (const { table, column, type } of ADDED_COLUMNS) {
      if (db.dialect === "postgres") await sql.exec(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} ${type}`);
      else if (!(await sql.query(`SELECT name FROM pragma_table_info('${table}') WHERE name = $1`, [column])).length) await sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
    }
  });
  return db;
}
