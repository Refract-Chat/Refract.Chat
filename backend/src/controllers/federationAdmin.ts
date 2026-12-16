import {
  IAdminFederatedInstanceResponse,
  IAdminFederationResponse,
  IAdminFederationWipeResponse,
  IAdminFederationIssuesResponse,
  IAdminFederationIssuesActionResponse,
  IFederationHeldDecision,
} from "@refract-chat/sdk";

import FederationAdminService from "../services/federationAdmin";
import { sendSuccess, sendError } from "../lib/responseHelper";

const HELD_DECISIONS: IFederationHeldDecision[] = ["process", "discard"];

type Decision = Promise<IAdminFederatedInstanceResponse["instance"]>;

const parseInstanceId = (request) => {
  const instanceId = Number(request.params.instanceId);
  return Number.isSafeInteger(instanceId) && instanceId > 0 ? instanceId : null;
};

/** One instance's decision, by the row id in the path; replies with the instance as it now is. */
const decide = (operation: (instanceId: number) => Decision) => async (request, response, next) => {
  try {
    const instanceId = parseInstanceId(request);
    if (!instanceId) return sendError(response, "invalid_parameters", "invalid instance id");
    response.set("Cache-Control", "no-store");
    return sendSuccess<IAdminFederatedInstanceResponse>(response, {
      instance: await operation(instanceId),
    });
  } catch (error) {
    next(error);
  }
};

/** What to do with what the instance sent while it waited; there is no default, an admin says. */
const withHeld =
  (operation: (instanceId: number, held: IFederationHeldDecision) => Decision) => async (request, response, next) => {
    const held = request.body?.heldMessages;
    if (!HELD_DECISIONS.includes(held))
      return sendError(response, "invalid_parameters", 'heldMessages must be "process" or "discard"');
    return decide((instanceId) => operation(instanceId, held))(request, response, next);
  };

/** Retry or dismiss issues at an instance: `keys` in the body, or all of them when it has none. */
const onIssues =
  (operation: (instanceId: number, keys?: string[]) => Promise<number>) => async (request, response, next) => {
    try {
      const instanceId = parseInstanceId(request);
      if (!instanceId) return sendError(response, "invalid_parameters", "invalid instance id");
      const keys = request.body?.keys;
      if (
        keys !== undefined &&
        (!Array.isArray(keys) ||
          keys.length > 500 ||
          !keys.every((key) => typeof key === "string" && key.length > 0 && key.length <= 320))
      ) {
        return sendError(response, "invalid_parameters", "keys must be a list of issue keys");
      }
      return sendSuccess<IAdminFederationIssuesActionResponse>(response, { count: await operation(instanceId, keys) });
    } catch (error) {
      next(error);
    }
  };

export default class FederationAdminController {
  static overview = async (request, response, next) => {
    try {
      response.set("Cache-Control", "no-store");
      return sendSuccess<IAdminFederationResponse>(response, await FederationAdminService.overview());
    } catch (error) {
      next(error);
    }
  };

  static approve = withHeld((instanceId, held) => FederationAdminService.approve(instanceId, held));
  static reject = decide((instanceId) => FederationAdminService.reject(instanceId));
  static acceptKey = withHeld((instanceId, held) => FederationAdminService.acceptKey(instanceId, held));
  static rejectKey = decide((instanceId) => FederationAdminService.rejectKey(instanceId));
  static check = decide((instanceId) => FederationAdminService.check(instanceId));

  /** What has a problem at an instance, newest first. */
  static issues = async (request, response, next) => {
    try {
      const instanceId = parseInstanceId(request);
      if (!instanceId) return sendError(response, "invalid_parameters", "invalid instance id");
      response.set("Cache-Control", "no-store");
      return sendSuccess<IAdminFederationIssuesResponse>(response, await FederationAdminService.issues(instanceId));
    } catch (error) {
      next(error);
    }
  };

  static retryIssues = onIssues((instanceId, keys) => FederationAdminService.retryIssues(instanceId, keys));
  static dismissIssues = onIssues((instanceId, keys) => FederationAdminService.dismissIssues(instanceId, keys));

  /** The instance is gone afterwards, so this replies with what was removed rather than the instance. */
  static wipe = async (request, response, next) => {
    try {
      const instanceId = parseInstanceId(request);
      if (!instanceId) return sendError(response, "invalid_parameters", "invalid instance id");
      response.set("Cache-Control", "no-store");
      return sendSuccess<IAdminFederationWipeResponse>(response, {
        wiped: await FederationAdminService.wipe(instanceId),
      });
    } catch (error) {
      next(error);
    }
  };
}
