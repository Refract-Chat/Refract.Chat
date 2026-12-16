import express, { NextFunction, Request, RequestHandler, Response } from "express";
import ConfigLibrary from "../lib/config";
import { ApplicationError } from "../lib/applicationError";
import { fileUploadTooLarge } from "../lib/uploadLimits";
import InstanceSettingsService from "../services/instanceSettings";

function rejectBody(request: Request, response: Response, next: NextFunction, error: ApplicationError): void {
  // Reply immediately and drain without retaining body chunks. Let Node finish
  // HTTP framing: forcibly closing during a large upload can hide this useful
  // 413 response behind a client-side connection-reset error.
  // A client may abort immediately after a rejection; consume the resulting
  // stream error even though the body parser has already detached its handlers.
  request.once("error", () => undefined);
  request.resume();
  next(error);
}

function jsonTooLarge(): ApplicationError {
  const limit = ConfigLibrary.getUploadConfig().jsonBodyLimitBytes;
  return new ApplicationError(
    "invalid_parameters",
    `This request is too large. JSON request bodies cannot exceed ${limit / 1024} KiB (${limit} bytes). Send less data and try again.`,
    413,
  );
}

let parserLimit: number;
let parseJson: RequestHandler;

/** JSON and file uploads have separate operator-configured caps. */
export const jsonRequestBody: RequestHandler = (request, response, next) => {
  if (!request.is(["application/json", "application/*+json"])) {
    const hasBody = Number(request.get("Content-Length")) > 0 || !!request.get("Transfer-Encoding");
    if (!hasBody) {
      request.body ??= {};
      return next();
    }
    // Binary readers are route-specific and run only after authentication.
    const binaryEndpoint =
      request.method === "POST" &&
      /^\/(?:media\/pending|emoji\/import|server\/[1-9]\d*\/bots\/[1-9]\d*\/avatar)\/?$/i.test(request.path);
    if (binaryEndpoint && request.is("application/octet-stream")) return next();
    return rejectBody(
      request,
      response,
      next,
      new ApplicationError(
        "invalid_parameters",
        "Send this request as application/json. File upload endpoints also accept application/octet-stream.",
        415,
      ),
    );
  }
  const encoding = request.get("Content-Encoding");
  if (encoding && encoding.toLowerCase() !== "identity")
    return rejectBody(
      request,
      response,
      next,
      new ApplicationError(
        "invalid_parameters",
        "Compressed JSON requests are not supported. Send uncompressed JSON.",
        415,
      ),
    );
  const length = Number(request.get("Content-Length"));
  const limit = ConfigLibrary.getUploadConfig().jsonBodyLimitBytes;
  if (length > limit) return rejectBody(request, response, next, jsonTooLarge());
  if (parserLimit !== limit) {
    parseJson = express.json({ limit, inflate: false, type: ["application/json", "application/*+json"] });
    parserLimit = limit;
  }
  parseJson(request, response, (error) => {
    if (error?.type === "entity.too.large") return rejectBody(request, response, next, jsonTooLarge());
    next(error);
  });
};

/** Mount after authentication/rate limits. Route-specific caps can only lower the instance cap. */
export function parseFileUpload(optionalMaximumBytes?: number): RequestHandler {
  if (optionalMaximumBytes !== undefined && (!Number.isSafeInteger(optionalMaximumBytes) || optionalMaximumBytes <= 0))
    throw new Error("A file upload route cap must be a positive integer number of bytes.");
  return async (request, response, next) => {
    if (!request.is("application/octet-stream")) return next();
    try {
      const encoding = request.get("Content-Encoding");
      if (encoding && encoding.toLowerCase() !== "identity")
        return rejectBody(
          request,
          response,
          next,
          new ApplicationError(
            "invalid_parameters",
            "Compressed file uploads are not supported. Send the original file without HTTP compression.",
            415,
          ),
        );
      const limit = Math.min(await InstanceSettingsService.getMaxFileSizeBytes(), optionalMaximumBytes ?? Infinity);
      if (request.aborted || request.destroyed)
        return next(new ApplicationError("invalid_parameters", "The file upload was interrupted. Try again."));
      const length = Number(request.get("Content-Length"));
      if (length > limit) return rejectBody(request, response, next, fileUploadTooLarge(limit));

      let received = 0;
      let finished = false;
      const chunks: Buffer[] = [];
      const cleanup = () => {
        request.off("data", onData);
        request.off("end", onEnd);
        request.off("aborted", onAborted);
        request.off("error", onError);
      };
      const fail = (error: ApplicationError) => {
        if (finished) return;
        finished = true;
        chunks.length = 0;
        cleanup();
        rejectBody(request, response, next, error);
      };
      const onData = (chunk: Buffer) => {
        received += chunk.length;
        if (received > limit) return fail(fileUploadTooLarge(limit));
        chunks.push(chunk);
      };
      const onEnd = () => {
        if (finished) return;
        finished = true;
        cleanup();
        request.body = Buffer.concat(chunks, received);
        next();
      };
      const onAborted = () =>
        fail(new ApplicationError("invalid_parameters", "The file upload was interrupted. Try again."));
      const onError = () =>
        fail(new ApplicationError("invalid_parameters", "The file upload could not be read. Try again."));
      request.on("data", onData);
      request.once("end", onEnd);
      request.once("aborted", onAborted);
      request.once("error", onError);
    } catch (error) {
      next(error);
    }
  };
}
