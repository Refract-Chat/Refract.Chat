import { ApplicationError } from "./applicationError";

/** Share the same actionable message between transport and storage boundaries. */
export function fileUploadTooLarge(limitBytes: number): ApplicationError {
  const megabytes = limitBytes / (1024 * 1024);
  return new ApplicationError(
    "invalid_parameters",
    `This file is too large. The current upload limit is ${megabytes} MB (${limitBytes} bytes). Choose a smaller file.`,
    413,
  );
}
