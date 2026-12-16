import { appLogger } from "./logging";

import { Request, Response, NextFunction } from "express";
import { sendError } from "../lib/responseHelper";
import { ApplicationError } from "../lib/applicationError";

const INPUT_ERRORS = new Set([
  "Email is required",
  "Password is required",
  "Invalid email format",
  "New email is required",
  "email is required",
  "Email auth method not found for user",
  "Password must be at most 72 UTF-8 bytes",
]);

export default function errorHandler(err: any, req: Request, res: Response, next: NextFunction): void {
  if (res.headersSent) return next(err);
  if (err instanceof ApplicationError) {
    sendError(res, err.code, err.message, err.status);
    return;
  }
  const message = err instanceof Error ? err.message : typeof err === "string" ? err : "";
  if (INPUT_ERRORS.has(message)) {
    sendError(res, "invalid_parameters", message);
    return;
  }
  if (message === "Account access denied") {
    sendError(res, "account_denied", undefined, 403);
    return;
  }
  if (message === "Public registration is disabled on this instance") {
    sendError(res, "insufficient_permissions", message, 403);
    return;
  }
  if (err?.type === "entity.parse.failed") {
    sendError(res, "invalid_parameters", "The request contains invalid JSON.");
    return;
  }
  if (err?.type === "entity.too.large") {
    const limit = Number.isSafeInteger(err.limit) && err.limit > 0 ? ` The maximum is ${err.limit} bytes.` : "";
    sendError(res, "invalid_parameters", `That request is too large.${limit} Send less data and try again.`, 413);
    return;
  }
  if (err?.type === "encoding.unsupported") {
    sendError(
      res,
      "invalid_parameters",
      "Compressed request bodies are not supported. Send an uncompressed request.",
      415,
    );
    return;
  }
  if (err?.type === "charset.unsupported") {
    sendError(res, "invalid_parameters", "That text encoding is not supported. Send JSON encoded as UTF-8.", 415);
    return;
  }
  if (err?.type === "request.aborted" || err?.type === "request.size.invalid") {
    sendError(res, "invalid_parameters", "The request body was incomplete. Send the request again.", 400);
    return;
  }
  if (err?.name === "SequelizeUniqueConstraintError") {
    sendError(res, "invalid_parameters", "That value is already in use. Choose another value.", 409);
    return;
  }
  if (err?.name === "SequelizeValidationError") {
    sendError(res, "invalid_parameters", "Check the information you entered and try again.");
    return;
  }
  const errorMessage = err instanceof Error ? err.message : String(err);
  const errorStack = err instanceof Error ? err.stack : undefined;
  appLogger.error("Unhandled error in request", {
    path: req.path,
    method: req.method,
    message: errorMessage,
    stack: errorStack,
  });

  if (res.headersSent) {
    return next(err);
  }

  // custom application errors
  if (typeof err === "string") {
    sendError(res, "internal_server_error", undefined, 500);
    return;
  }

  // default to 500 server error
  sendError(res, "internal_server_error", undefined, 500);
}
