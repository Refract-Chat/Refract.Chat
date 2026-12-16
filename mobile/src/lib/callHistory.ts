import AsyncStorage from "@react-native-async-storage/async-storage";

export type CallOutcome = "ringing" | "missed" | "answered" | "declined";
export interface CallRecord {
  channelId: number;
  startedAt: number;
  callerName: string;
  outcome: CallOutcome;
  seen: boolean;
}
export interface CallAccount {
  instanceUrl: string;
  userId: number;
}
const listeners = new Set<() => void>();
let mutation: Promise<unknown> = Promise.resolve();
const key = (account: CallAccount) => `refract.calls:${account.instanceUrl.replace(/\/+$/, "")}:${account.userId}`;

export const subscribeCallHistory = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export async function readCallHistory(account: CallAccount): Promise<CallRecord[]> {
  try {
    const records: unknown = JSON.parse((await AsyncStorage.getItem(key(account))) ?? "[]");
    if (!Array.isArray(records)) return [];
    return records
      .filter(
        (record): record is CallRecord =>
          Number.isSafeInteger(record?.channelId) &&
          record.channelId > 0 &&
          Number.isFinite(record?.startedAt) &&
          typeof record?.callerName === "string" &&
          ["ringing", "missed", "answered", "declined"].includes(record?.outcome),
      )
      .slice(0, 100)
      .map((record) => ({
        ...record,
        outcome: record.outcome === "ringing" && Date.now() - record.startedAt > 60_000 ? "missed" : record.outcome,
      }));
  } catch {
    return [];
  }
}

function update(account: CallAccount, change: (records: CallRecord[]) => CallRecord[]) {
  const job = mutation.then(async () => {
    const records = change(await readCallHistory(account))
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 100);
    await AsyncStorage.setItem(key(account), JSON.stringify(records));
    listeners.forEach((listener) => listener());
  });
  mutation = job.catch(() => undefined);
  return job;
}

/** Socket and push delivery of the same ring share one entry. Completed calls never regress to ringing. */
export function recordIncomingCall(account: CallAccount, record: Omit<CallRecord, "seen">) {
  return update(account, (records) => {
    const previous = records.find(
      (entry) => entry.channelId === record.channelId && Math.abs(entry.startedAt - record.startedAt) < 5000,
    );
    if (!previous) return [{ ...record, seen: false }, ...records];
    return records.map((entry) =>
      entry !== previous
        ? entry
        : {
            ...entry,
            callerName: record.callerName || entry.callerName,
            outcome:
              entry.outcome === "answered" || entry.outcome === "declined"
                ? entry.outcome
                : record.outcome === "ringing"
                  ? entry.outcome
                  : record.outcome,
          },
    );
  });
}

export function finishIncomingCall(
  account: CallAccount,
  channelId: number,
  outcome: Exclude<CallOutcome, "ringing">,
  startedAt?: number,
) {
  return update(account, (records) => {
    const current = records.find(
      (entry) =>
        entry.channelId === channelId &&
        (startedAt === undefined
          ? Date.now() - entry.startedAt < 60_000
          : Math.abs(entry.startedAt - startedAt) < 5000) &&
        (entry.outcome === "ringing" || entry.outcome === "missed"),
    );
    return records.map((entry) => (entry === current ? { ...entry, outcome } : entry));
  });
}
export const markCallsSeen = (account: CallAccount) =>
  update(account, (records) => records.map((entry) => ({ ...entry, seen: true })));
export const clearCallHistory = (account: CallAccount) => update(account, () => []);
