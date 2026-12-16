import type { DataStore } from "./dataStore.ts";
import { appStore } from "./appStore.ts";
import { calendarStore } from "./calendarStore.ts";
import { calendarInvitationStore } from "./calendarInvitationStore.ts";
import { approvalStore } from "./approvalStore.ts";
import { emojiStore } from "./emojiStore.ts";
import { friendStore } from "./friendStore.ts";
import { federationDeliveryStore } from "./federationDeliveryStore.ts";
import { channelMemberStore } from "./channelMemberStore.ts";
import { channelStore } from "./channelStore.ts";
import { conversationStore } from "./conversationStore.ts";
import { instanceStore } from "./instanceStore.ts";
import { liveChannelStore } from "./liveChannelStore.ts";
import { messageStore } from "./messageStore.ts";
import { peerStore } from "./peerStore.ts";
import { profileStore } from "./profileStore.ts";
import { roleStore } from "./roleStore.ts";
import { selectionStore } from "./selectionStore.ts";
import { serverMemberStore } from "./serverMemberStore.ts";
import { serverStore } from "./serverStore.ts";
import { soundboardStore } from "./soundboardStore.ts";
import { typingStore } from "./typingStore.ts";
import { unreadStore } from "./unreadStore.ts";
import { userStore } from "./userStore.ts";
import { voiceAccessStore } from "./voiceAccessStore.ts";

/**
 * Every store fed by the socket. DataStoresBridge registers each one's events
 * and clears them all when the signed-in user changes. Where one event feeds
 * several stores, they see it in this order. The type here is what checks each
 * store meets DataStore: `satisfies` on a store's own object would also reject
 * the members readers use, such as `get` and `load`.
 */
export const dataStores: readonly DataStore[] = [
  // first: who people are is what the others build on
  userStore,
  // what is open: emptied for the next account like the rest
  selectionStore,
  // what the app is loading
  appStore,
  // the servers this user is in, then their members and roles
  serverStore,
  serverMemberStore,
  roleStore,
  // each server's channels and categories
  channelStore,
  // voice channels moved into for now, listed in channelStore while they last
  voiceAccessStore,
  // direct messages and groups
  conversationStore,
  // unread counts and read positions; a new message is counted after the conversation list moves it up
  unreadStore,
  // each channel's messages; a new message is listed after it is counted
  messageStore,
  friendStore,
  // what other instances made of what this user sent them
  federationDeliveryStore,
  profileStore,
  channelMemberStore,
  typingStore,
  soundboardStore,
  calendarStore,
  calendarInvitationStore,
  liveChannelStore,
  instanceStore,
  approvalStore,
  emojiStore,
  peerStore,
];
