import type { Request, Response, NextFunction } from "express";
import { PUSH_RELAY_WELL_KNOWN_PATH } from "@refract-chat/sdk";
import FederationKeys from "../federation/keys";
import FederationPolicy from "../federation/policy";
import PushRelayService from "../services/pushRelay";

export { PUSH_RELAY_WELL_KNOWN_PATH };
const handle =
  (operation: () => Promise<unknown>) => async (_request: Request, response: Response, next: NextFunction) => {
    response.set("Cache-Control", "no-store");
    try {
      response.json(await operation());
    } catch (error) {
      next(error);
    }
  };

export default class PushRelayController {
  static status = handle(() => PushRelayService.getStatus());
  static register = handle(() => PushRelayService.register());
  static check = handle(() => PushRelayService.check());
  static identity = (_request: Request, response: Response, next: NextFunction) => {
    try {
      response
        .set("Cache-Control", "public, max-age=300")
        .json({ base_url: FederationPolicy.localDomain(), public_key: FederationKeys.publicKey() });
    } catch (error) {
      next(error);
    }
  };
}
