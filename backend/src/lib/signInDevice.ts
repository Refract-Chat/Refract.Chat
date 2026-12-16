import { CLIENT_KIND_HEADER, parseClientKind, type IClientKind } from "@refract-chat/sdk";

/** What a sign-in records about the device it was made on, for the account's sign-in list */
export interface ISignInDevice {
  userAgent: string | null;
  clientKind: IClientKind;
  ip: string | null;
}

// the user agent is text the client sends, so it is kept short before it is stored
const MAX_USER_AGENT_LENGTH = 512;

export function deviceFromRequest(request: {
  get(name: string): string | undefined;
  userAgent?: string;
  clientIp?: string;
}): ISignInDevice {
  const userAgent = request.userAgent ? request.userAgent.slice(0, MAX_USER_AGENT_LENGTH) : null;
  return {
    userAgent,
    clientKind: parseClientKind(request.get(CLIENT_KIND_HEADER)),
    ip: request.clientIp || null,
  };
}
