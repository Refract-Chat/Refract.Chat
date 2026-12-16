import { QueryTypes, type Options, type Sequelize } from "sequelize";
import { performance } from "node:perf_hooks";

const initialized = new WeakSet<Sequelize>();
/** One DELETE per table, built once: the schema never changes after initialisation. */
const clearStatements = new WeakMap<Sequelize, string>();

type SqliteDatabase = { exec(sql: string, callback: (error: Error | null) => void): void };

/** Test cleanup must never run against development data or a shared database. */
export async function initializeTestDatabase(connection: Sequelize): Promise<void> {
  // Sequelize 6 exposes resolved options at runtime but omits them from its class type.
  const options = (connection as Sequelize & { options: Options }).options;
  if (connection.getDialect() !== "sqlite" || options.storage !== ":memory:") {
    throw new Error("Test database setup requires an isolated, in-memory SQLite database.");
  }
  if (initialized.has(connection)) return;
  await connection.sync({ force: true });
  initialized.add(connection);
}

export async function resetTestDatabase(connection: Sequelize): Promise<void> {
  await initializeTestDatabase(connection);
  let statements = clearStatements.get(connection);
  if (statements === undefined) {
    const tables = await connection.query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      { type: QueryTypes.SELECT },
    );
    // sqlite_sequence too, so ids restart with every test
    statements = [...tables.map(({ name }) => name), "sqlite_sequence"]
      .map((name) => `DELETE FROM "${name.replaceAll('"', '""')}";`)
      .join("\n");
    clearStatements.set(connection, statements);
  }
  // Every table in one driver call (exec runs them all), rather than
  // Sequelize's truncate, which queries once per model: 6 ms of every test.
  // Keep the tables, constraints and indexes. FK checks are off while the
  // cyclic model graph is cleared, then back on, as Sequelize's truncate does.
  const database = (await connection.connectionManager.getConnection({ type: "write" })) as SqliteDatabase;
  const exec = (sql: string) =>
    new Promise<void>((resolve, reject) => database.exec(sql, (error) => (error ? reject(error) : resolve())));
  try {
    await exec(`PRAGMA foreign_keys = OFF;\n${statements}`);
  } finally {
    await exec("PRAGMA foreign_keys = ON;");
  }
}

/** Keep a stalled CI hook useful without printing SQL, credentials or payloads. */
export async function setupStep<T>(label: string, operation: () => Promise<T>): Promise<T> {
  const start = performance.now();
  const timer = setTimeout(() => {
    console.warn(`[test setup] Still waiting for ${label} after 5 seconds.`);
  }, 5000);
  timer.unref();
  try {
    return await operation();
  } catch (cause) {
    throw new Error(`[test setup] Failed during ${label}.`, { cause });
  } finally {
    clearTimeout(timer);
    const elapsed = performance.now() - start;
    if (elapsed >= 5000) console.warn(`[test setup] ${label} finished after ${(elapsed / 1000).toFixed(1)}s.`);
  }
}
