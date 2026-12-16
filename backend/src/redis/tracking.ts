import { RedisStorage } from "./redis";
import crypto from "crypto";

// errors tracked for 48 hours
const ERROR_TTL_SECONDS = 60 * 60 * 24 * 2; // 48 hours

interface ErrorPayload {
  timestamp: number;
  errorClass: string;
  severity: "error" | "fatal" | "critical";
  message: string;
  stack?: string;
  service?: string;
  metadata?: any;
  requestContext?: {
    path?: string;
    method?: string;
    userId?: number;
  };
  lineNumbers?: {
    file?: string;
    line?: number;
    column?: number;
  };
}

export default class TrackingStore {
  private storage: RedisStorage;

  private errorTrackerKey: string = "error_tracker";

  constructor(storage: RedisStorage) {
    this.storage = storage;
  }

  /**
   * track a new error to redis with automatic TTL expiry
   * allows optional errorClass/identifier for grouping
   * generates unique key per error with timestamp and uuid
   */
  async trackError(errorData: ErrorPayload): Promise<void> {
    const errorClass = errorData.errorClass || "unknown";
    const uuid = crypto.randomUUID();
    const timestamp = errorData.timestamp || Date.now();

    const key = `${this.errorTrackerKey}:${errorClass}:${timestamp}:${uuid}`;

    // normalize stack trace to extract line numbers if not already provided
    if (errorData.stack && !errorData.lineNumbers) {
      const lineInfo = this.extractLineNumbersFromStack(errorData.stack);
      errorData.lineNumbers = lineInfo;
    }

    await this.storage.putRedisTTL(key, errorData, ERROR_TTL_SECONDS);
  }

  /**
   * parse stack trace to extract file, line, and column numbers from first meaningful frame
   */
  private extractLineNumbersFromStack(stack: string): { file?: string; line?: number; column?: number } {
    const lines = stack.split("\n");

    // skip the first line (error message) and look for file references
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i].trim();

      // match patterns like "at /path/to/file.ts:123:456" or "at functionName (/path/to/file.ts:123:456)"
      // first try to match inside parentheses (most common): "at func (/path/file.ts:123:456)"
      let match = line.match(/\(([^)]+):(\d+):(\d+)\)/);

      if (match) {
        const file = match[1];
        const lineNum = parseInt(match[2], 10);
        const col = parseInt(match[3], 10);
        return { file, line: lineNum, column: col };
      }

      // fallback: match at end of line after "at": "at /path/file.ts:123:456"
      match = line.match(/at\s+(.+?):(\d+):(\d+)$/);
      if (match) {
        const file = match[1];
        const lineNum = parseInt(match[2], 10);
        const col = parseInt(match[3], 10);
        return { file, line: lineNum, column: col };
      }
    }

    return {};
  }
}
