import { Transaction } from "sequelize";
import database from "../../models";

// SQLite's in-memory database has one connection. File-backed SQLite also
// needs the writer lock before reading: a deferred read transaction cannot
// safely upgrade while another connection writes (SQLITE_BUSY). Other
// databases serialize conflicting credential changes through row locks.
let sqliteQueue: Promise<unknown> = Promise.resolve();
export function runTransaction<T>(operation: (transaction: Transaction) => Promise<T>): Promise<T> {
  if (database.sequelize.getDialect() !== "sqlite") return database.sequelize.transaction(operation) as Promise<T>;
  const run = () => database.sequelize.transaction({ type: Transaction.TYPES.IMMEDIATE }, operation) as Promise<T>;
  const pending = sqliteQueue.then(run, run);
  sqliteQueue = pending.catch(() => undefined);
  return pending;
}
