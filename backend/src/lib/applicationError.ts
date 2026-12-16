import { IErrorCode } from "@refract-chat/sdk";

/** Deliberate, safe user-facing domain failure. Never wrap arbitrary exceptions in this. */
export class ApplicationError extends Error {
  constructor(
    public code: IErrorCode,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
