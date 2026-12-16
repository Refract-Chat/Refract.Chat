import { useCallback } from "react";

import type { MessageMention } from "@refract-chat/sdk";

import { useData } from "../contexts/DataContext";

/** How a mention token reads in a conversation: @name, @role, @everyone. */
export function useMentionLabel(serverId: number | null) {
  const { displayName, servers } = useData();

  return useCallback(
    (mention: MessageMention): string => {
      if (mention.type === "user" && mention.id) return `@${displayName(mention.id, serverId)}`;
      if (mention.type === "role" && mention.id) {
        const server = servers.find((entry) => entry.id === serverId);
        for (const member of server?.members ?? []) {
          const role = member.roles?.find((entry) => entry.id === mention.id);
          if (role) return `@${role.name}`;
        }
        return "@role";
      }
      return `@${mention.type}`;
    },
    [displayName, servers, serverId],
  );
}
