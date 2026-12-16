import { Response } from "express";

import { IErrorCode, IApiResponse, API_ERROR_MESSAGES } from "@refract-chat/sdk";

// custom JSON replacer to handle BigInt serialization
const jsonReplacer = (key: string, value: any) => {
  if (typeof value === "bigint") {
    return value.toString();
  }
  return value;
};

/**
 * Rewrite the status of any user the viewer has been masked from.
 *
 * Used as a JSON.parse reviver so masking rides along with the serialization
 * pass that already happens, rather than adding a second walk of the response.
 *
 * Matching on shape rather than on a list of endpoints is deliberate: a user
 * can appear anywhere in a response - nested in a server, a channel member, a
 * message author, a reaction - and any endpoint added later gets this for free.
 * The alternative, threading the viewer through every serializer, leaves the
 * masking one missed call site away from leaking the real status.
 */
const maskUserStatus = (masks: Map<number, string>) => (key: string, value: any) => {
  if (typeof value === "bigint") {
    return value.toString();
  }

  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return value;
  }

  // the shape of a serialized user carrying presence
  const userId = typeof value.userId === "number" ? value.userId : value.id;
  if (typeof userId !== "number" || !("activeStatus" in value)) {
    return value;
  }

  const maskedStatus = masks.get(userId);
  if (!maskedStatus) return value;

  return {
    ...value,
    activeStatus: maskedStatus,
    mobilePlatform: null,
    // a custom status message would give away the real one, so it goes with it
    statusMessage: null,
    statusEmoji: null,
  };
};

/** Shared by HTTP responses and sockets, including users nested in membership events. */
export const applyStatusMasks = (data: any, masks: Map<number, string>) =>
  JSON.parse(JSON.stringify(data, jsonReplacer), maskUserStatus(masks));

/** Most events contain only public user fields and need no per-viewer serialization. */
export function carriesUserStatus(value: any, seen = new Set<object>()): boolean {
  if (!value || typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  if (typeof value.toJSON === "function") return carriesUserStatus(value.toJSON(), seen);
  if ("activeStatus" in value && (typeof value.id === "number" || typeof value.userId === "number")) return true;
  return Object.values(value).some((child) => carriesUserStatus(child, seen));
}

/**
 * send a successful response with typed data
 * automatically includes { success: true } in response
 * `T` must be a valid response interface, `data` must match response properties minus success
 */
export const sendSuccess = <T extends IApiResponse>(
  response: Response,
  data: Omit<T, "success">,
  statusCode: number = 200,
): Response => {
  // populated by the auth chain; absent on unauthenticated routes
  const masks: Map<number, string> | undefined = (response.req as any)?.statusMasks;

  const cleanData =
    masks && masks.size > 0 ? applyStatusMasks(data, masks) : JSON.parse(JSON.stringify(data, jsonReplacer));

  return response.status(statusCode).json({
    success: true,
    ...cleanData,
  } as T);
};

/**
 * send an error response with error code and optional message
 * automatically includes { success: false } in response
 * `code` must be one of the defined error codes, `message` is optional context
 */
export const sendError = (
  response: Response,
  code: IErrorCode,
  message?: string,
  statusCode: number = 400,
): Response => {
  return response.status(statusCode).json({
    success: false,
    error: {
      code,
      message: message || API_ERROR_MESSAGES[code],
    },
  });
};
