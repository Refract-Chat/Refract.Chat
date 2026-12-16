import React, { useState } from "react";
import { api, type IUserSimple } from "@refract-chat/sdk";
import { FriendsHome } from "../../src/components/shell/FriendsHome";
import { JoinServerDialog } from "../../src/components/invites/JoinServerDialog";

const remoteUser = {
  id: 42,
  username: "alice@remote.example:9443",
  instance: "remote.example:9443",
  guid: "user:remote.example:9443:d479de4c-ad01-413e-bf47-5d85cfdb0ceb",
} as IUserSimple;

type Deferred = { resolve: () => void; reject: () => void };
const remoteServer = { id: 72, name: "Remote lounge", createdBy: 42, members: [] };

export const federationControl = {
  enabled: true,
  searches: [] as string[],
  searchResults: [remoteUser],
  delaySearch: false,
  pendingSearches: [] as Deferred[],
  searchError: null as { code: string; message: string } | null,
  friendRequests: [] as number[],
  friendError: null as { code: string; message: string } | null,
  outgoing: [] as unknown[],
  previews: [] as unknown[][],
  joins: [] as unknown[][],
  delayPreview: false,
  pendingPreviews: [] as Deferred[],
  previewError: null as { code: string; message: string } | null,
  joinError: null as { code: string; message: string } | null,
  delayJoin: false,
  releaseJoin: null as (() => void) | null,
  delayRefresh: false,
  releaseRefresh: null as (() => void) | null,
  isMember: false,
  joined: false,
  events: [] as string[],
};

export function configureFederation() {
  const control = federationControl;
  const getServers = api.server.getUserServers.bind(api.server);
  Object.assign(api.instance, {
    getLocalDetails: async () => ({ instanceDetails: { federation: control.enabled } }),
  });
  Object.assign(api.user, {
    searchUsers: async (query: string) => {
      control.searches.push(query);
      const users = [...control.searchResults];
      if (control.delaySearch) {
        await new Promise<void>((resolve, reject) =>
          control.pendingSearches.push({
            resolve,
            reject: () => reject({ code: "federation_instance_unreachable", message: "Remote directory unavailable." }),
          }),
        );
      }
      if (control.searchError) throw control.searchError;
      return { users };
    },
  });
  Object.assign(api.friends, {
    getOutgoingFriendRequests: async () => ({ requests: [...control.outgoing] }),
    sendFriendRequest: async (userGuid: string) => {
      // recorded by id, as the specs read them
      const userId = userGuid === remoteUser.guid ? remoteUser.id : Number.NaN;
      control.friendRequests.push(userId);
      if (control.friendError) throw control.friendError;
      const friendship = { id: 91, initiatorId: 1, recipientId: userId, status: "PENDING", user: remoteUser };
      control.outgoing.push(friendship);
      return { friendship };
    },
  });
  Object.assign(api.server, {
    getInviteLink: async (code: string, instance: string | null = null) => {
      control.previews.push([code, instance]);
      const isMember = control.isMember;
      if (control.delayPreview) {
        await new Promise<void>((resolve, reject) =>
          control.pendingPreviews.push({
            resolve,
            reject: () => reject({ code: "invite_link_not_found", message: "Stale invite missing." }),
          }),
        );
      }
      if (control.previewError) throw control.previewError;
      return {
        invite: {
          code,
          server: {
            ...remoteServer,
            name: instance ? `Lounge at ${instance}` : "Local lounge",
            icon: null,
            banner: null,
            description: "A place to meet remote friends",
            memberCount: 3,
          },
          inviter: remoteUser,
          expiresAt: null,
          isMember,
        },
      };
    },
    joinWithInviteLink: async (code: string, instance: string | null = null) => {
      control.joins.push([code, instance]);
      if (control.delayJoin) await new Promise<void>((resolve) => (control.releaseJoin = resolve));
      if (control.joinError) throw control.joinError;
      control.joined = true;
      control.events.push("joined");
      return { serverId: remoteServer.id, alreadyMember: control.isMember };
    },
    getUserServers: async () => {
      const result = await getServers();
      if (!control.joined && !control.isMember) return result;
      control.events.push("refresh-start");
      if (control.delayRefresh) await new Promise<void>((resolve) => (control.releaseRefresh = resolve));
      control.events.push("refresh-complete");
      return { servers: [...result.servers, remoteServer] };
    },
  });
}

export function FederationProbe() {
  const [joining, setJoining] = useState(false);
  return (
    <main className="p-4">
      <FriendsHome />
      <button onClick={() => setJoining(true)}>Join by invite</button>
      <JoinServerDialog open={joining} onOpenChange={setJoining} />
    </main>
  );
}
