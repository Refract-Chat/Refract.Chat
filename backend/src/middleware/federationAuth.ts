import { NextFunction, Request, Response } from "express";

import { FEDERATION_HEADERS, isGuidOfType, guidInstance } from "@refract-chat/sdk";

import { sendError } from "../lib/responseHelper";
import { appLogger } from "./logging";
import redisStorage from "../redis/redis";
import FederationAvailability from "../federation/availability";
import FederationKeys from "../federation/keys";
import FederationPolicy from "../federation/policy";
import InstanceRegistry, { pendingWellKnown } from "../federation/registry";
import { Check, FederationRequestBody, SchemaContext, SchemaError, requestBodies } from "../federation/schema";
import { MAX_CLOCK_SKEW_MS, digestOf, isFreshDate, signingString } from "../federation/signing";

function refuse(response: Response, reason: string, request: Request) {
  appLogger.warn("[federation] refused request", {
    reason,
    instance: request.get(FEDERATION_HEADERS.instance),
    method: request.method,
    path: request.originalUrl,
  });
  return sendError(response, "federation_signature_invalid", undefined, 401);
}

/**
 * Verify a request from another instance, and say who it is from.
 *
 * Runs on the raw body, before it is parsed, since the signature covers the
 * exact bytes. A request passes only if it is meant for us, recent, unaltered,
 * signed with the key we pinned for its sender, not one we have already seen,
 * and from an instance policy lets in. Its actor, if any, must be one of the
 * sender's own users: an instance only ever vouches for its own people.
 *
 * Cheap checks come first, and nothing is fetched from anywhere for a request
 * whose sender we already know. A request signed with a new key waiting for an
 * admin, or from an instance waiting for approval, passes as `trusted: false`:
 * its events are held, and anything else is refused (`requireTrustedInstance`).
 *
 * Sets `request.federation`, with the actor's local copy when there is one.
 */
export function federationAuth() {
  return async (request: Request, response: Response, next: NextFunction) => {
    try {
      if (!FederationPolicy.isEnabled()) return sendError(response, "federation_disabled", undefined, 404);

      const origin = request.get(FEDERATION_HEADERS.instance) ?? "";
      const target = request.get(FEDERATION_HEADERS.target) ?? "";
      const date = request.get(FEDERATION_HEADERS.date) ?? "";
      const digest = request.get(FEDERATION_HEADERS.digest) ?? "";
      const signature = request.get(FEDERATION_HEADERS.signature) ?? "";
      const actor = request.get(FEDERATION_HEADERS.actor) || null;

      if (!origin || !target || !date || !digest || !signature) return refuse(response, "missing headers", request);
      if (target !== FederationPolicy.localDomain()) return refuse(response, "meant for another instance", request);
      if (!isFreshDate(date)) return refuse(response, "date outside the allowed window", request);
      if (!FederationPolicy.isAllowed(origin)) {
        return sendError(response, "federation_instance_blocked", undefined, 403);
      }

      const body: Buffer = Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
      if (digestOf(body) !== digest) return refuse(response, "body does not match digest", request);
      if (actor && (!isGuidOfType(actor, "user") || guidInstance(actor) !== origin)) {
        return refuse(response, "actor is not one of the sender's users", request);
      }

      const signed = signingString({
        method: request.method,
        path: request.originalUrl,
        instance: origin,
        target,
        date,
        digest,
        actor,
      });
      let instance = await InstanceRegistry.getByDomain(origin);
      if (!instance?.publicKey) instance = await InstanceRegistry.discover(origin);
      if (!instance?.publicKey) {
        // We couldn't read its key just now (its file didn't answer, or we looked a moment ago). That
        // isn't a bad signature: saying so would have it drop what it sent for good. Told to come
        // back, it sends again, and by then we may be able to tell who it is.
        appLogger.warn("[federation] could not verify a request yet: its instance's key isn't known", {
          instance: origin,
          method: request.method,
          path: request.originalUrl,
        });
        return sendError(response, "federation_instance_unreachable", "This instance can't verify yours yet.", 503);
      }
      if (instance.trust === "rejected") return sendError(response, "federation_instance_blocked", undefined, 403);

      let underReview = false;
      let valid = FederationKeys.verify(instance.publicKey, signed, signature);
      const pending = pendingWellKnown(instance);
      if (!valid && pending) {
        valid = FederationKeys.verify(pending.public_key, signed, signature);
        underReview = valid;
      }
      if (!valid) {
        // it may have rotated its key: the new one is set aside for an admin, never trusted here
        void InstanceRegistry.refresh(origin);
        return refuse(response, "bad signature", request);
      }
      const trusted = !underReview && instance.trust === "approved";

      // each signature is good once: a captured request can't be sent again
      if (
        !(await redisStorage.federation.throttle(`signature:${signature}`, Math.ceil((2 * MAX_CLOCK_SKEW_MS) / 1000)))
      ) {
        return refuse(response, "replayed request", request);
      }

      try {
        request.body = body.length ? JSON.parse(body.toString("utf8")) : {};
      } catch {
        return sendError(response, "invalid_parameters", "The request contains invalid JSON.");
      }

      let actorUser = null;
      if (actor && trusted) {
        const FederationShadows = require("../federation/shadows")
          .default as typeof import("../federation/shadows").default;
        actorUser = await FederationShadows.resolveUser(instance, actor);
      }

      request.federation = { instance, actorUser, trusted };
      if (trusted) {
        await InstanceRegistry.markSeen(instance.id, true);
        // it is running; whether we can reach it is checked, and what waits for it goes when we can
        await FederationAvailability.heardFrom(instance);
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Refuse a verified request from an instance an admin hasn't approved, or
 * signed with a key an admin hasn't accepted. Only its events are taken, to
 * hold until the admin decides.
 */
export function requireTrustedInstance() {
  return (request: Request, response: Response, next: NextFunction) => {
    if (request.federation?.trusted) return next();
    sendError(response, "instance_pending_approval", undefined, 403);
  };
}

/**
 * Check a verified request's route parameters and body against their schemas
 * before its handler runs; the body is replaced by the checked copy. Anything
 * malformed, or naming what its sender may not, is refused with a 400.
 */
export function federationRequest(spec: { params?: Record<string, Check<unknown>>; body?: FederationRequestBody }) {
  return (request: Request, response: Response, next: NextFunction) => {
    const context: SchemaContext = {
      origin: request.federation!.instance.baseUrl,
      local: FederationPolicy.localDomain(),
      actor: request.federation!.actorUser?.guid ?? null,
    };
    try {
      for (const [name, check] of Object.entries(spec.params ?? {})) check(request.params[name], context, name);
      if (spec.body) request.body = requestBodies[spec.body](request.body, context, "");
      next();
    } catch (error) {
      if (!(error instanceof SchemaError)) return next(error);
      appLogger.warn("[federation] refused request", {
        origin: context.origin,
        path: request.originalUrl,
        reason: error.message,
      });
      sendError(response, "invalid_parameters", error.message, 400);
    }
  };
}
