import { FederationActivityType } from "@refract-chat/sdk";

import type { InboxHandler } from "../inbox";
import activities from "./activities";
import buzz from "./buzz";
import channels from "./channels";
import friends from "./friends";
import messages from "./messages";
import servers from "./servers";
import typing from "./typing";
import users from "./users";
import voice from "./voice";

/** The handler for each kind of activity another instance can send us. */
const handlers: Partial<Record<FederationActivityType, InboxHandler>> = {
  ...(friends as Record<string, InboxHandler>),
  ...(users as Record<string, InboxHandler>),
  ...(servers as Record<string, InboxHandler>),
  ...(messages as Record<string, InboxHandler>),
  ...(channels as Record<string, InboxHandler>),
  ...(voice as Record<string, InboxHandler>),
  ...(typing as Record<string, InboxHandler>),
  ...(buzz as Record<string, InboxHandler>),
  ...(activities as Record<string, InboxHandler>),
};

export default handlers;
