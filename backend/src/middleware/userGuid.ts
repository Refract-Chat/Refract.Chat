import { Request, Response, NextFunction } from "express";
import { isGuidOfType } from "@refract-chat/sdk";

import FederationShadows from "../federation/shadows";
import { sendError } from "../lib/responseHelper";

/**
 * People are named by GUID in every route, never by their local id, which counts
 * up from 1 and would let anyone list everyone. Register as
 * `router.param("userGuid", resolveUserGuid)`: the person's local id is put in
 * `request.params.userId` for the handlers after it. A value that is not a user
 * GUID, or names nobody here, is answered as a missing user.
 */
export async function resolveUserGuid(request: Request, response: Response, next: NextFunction, value: string) {
  try {
    const [userId] = (await userIdsFromGuids([value])) ?? [];
    if (userId === undefined) return sendError(response, "user_not_found", undefined, 404);
    request.params.userId = String(userId);
    next();
  } catch (error) {
    next(error);
  }
}

/**
 * The local ids of the people a request body names by GUID, in the order given,
 * or null if any value is not a user GUID or names nobody here.
 */
export async function userIdsFromGuids(values: unknown): Promise<number[] | null> {
  if (!Array.isArray(values) || !values.every((value) => isGuidOfType(value, "user"))) return null;
  const ids = await FederationShadows.userIdsByGuid(values);
  const resolved = values.map((guid) => ids.get(guid));
  return resolved.every((id): id is number => id !== undefined) ? resolved : null;
}
