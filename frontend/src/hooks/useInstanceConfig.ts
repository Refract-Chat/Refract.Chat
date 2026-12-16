import { useSyncExternalStore } from "react";

import { instanceStore, type InstanceConfig } from "../lib/stores/instanceStore";
import { approvalStore } from "../lib/stores/approvalStore";

/** what this instance offers and allows; changes only when its settings do */
export function useInstanceConfig(): InstanceConfig {
  return useSyncExternalStore(instanceStore.subscribe, instanceStore.get);
}

const getPendingCount = () => approvalStore.get("pending") ?? 0;

/** accounts waiting for approval, for an administrator or moderator; 0 for anyone else */
export function usePendingApprovals() {
  const pendingApprovalCount = useSyncExternalStore(approvalStore.subscribe, getPendingCount);
  return { pendingApprovalCount, updatePendingApprovalCount: approvalStore.update };
}
