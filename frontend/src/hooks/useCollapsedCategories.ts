import { useCallback, useEffect, useState } from "react";
import { currentAccount } from "../lib/lastPlace";
import { readCollapsedCategories, writeCollapsedCategories } from "../lib/collapsedCategories";

/**
 * The sidebar categories collapsed in a server, kept on this device. Toggling
 * one also forgets any that are no longer among `categoryIds`.
 */
export function useCollapsedCategories(userId: number | null, serverId: number | null, categoryIds: number[]) {
  const read = useCallback(
    () => (userId === null || serverId === null ? [] : readCollapsedCategories(currentAccount(userId), serverId)),
    [userId, serverId],
  );
  const [collapsed, setCollapsed] = useState<number[]>(read);
  useEffect(() => setCollapsed(read()), [read]);

  const toggle = (categoryId: number) => {
    const next = collapsed.includes(categoryId)
      ? collapsed.filter((id) => id !== categoryId)
      : [...collapsed, categoryId].filter((id) => categoryIds.includes(id));
    setCollapsed(next);
    if (userId !== null && serverId !== null) writeCollapsedCategories(currentAccount(userId), serverId, next);
  };

  return { isCollapsed: (categoryId: number) => collapsed.includes(categoryId), toggle };
}
