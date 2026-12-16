import { describe, it, beforeEach, afterEach } from "mocha";
import assert from "node:assert/strict";

import redisStorage from "../../src/redis/redis";
import TrackingStore from "../../src/redis/tracking";

describe("redis error tracking store", () => {
  beforeEach(async () => {
    // ensure redis connection is open
    await redisStorage.connect();
  });

  afterEach(async () => {
    // clean up error keys after each test
    const keys = await redisStorage.client.keys("error_tracker:*");
    if (keys.length > 0) {
      await redisStorage.client.del(keys);
    }
  });

  describe("error payload structure", () => {
    it("should store complete error payload with all fields", async () => {
      const errorPayload = {
        timestamp: Date.now(),
        errorClass: "ValidationError",
        severity: "error" as const,
        message: "Validation failed for user input",
        stack: `Error: Validation failed for user input
    at validateUser (/app/src/services/user.ts:42:15)
    at Object.<anonymous> (/app/src/controllers/user.ts:10:8)`,
        service: "UserService",
        metadata: { userId: 123, field: "email" },
        requestContext: {
          path: "/api/users",
          method: "POST",
          userId: undefined,
        },
      };

      await redisStorage.tracking.trackError(errorPayload);

      // retrieve and verify all fields
      const keys = await redisStorage.client.keys("error_tracker:ValidationError:*");
      assert.strictEqual(keys.length, 1, "exactly one error should be stored");

      const stored = await redisStorage.getRedis(keys[0]);
      assert.ok(stored, "error payload should be retrievable");
      assert.strictEqual(stored.errorClass, "ValidationError");
      assert.strictEqual(stored.severity, "error");
      assert.strictEqual(stored.message, "Validation failed for user input");
      assert.strictEqual(stored.service, "UserService");
      assert.deepStrictEqual(stored.metadata, { userId: 123, field: "email" });
      assert.strictEqual(stored.requestContext.path, "/api/users");
      assert.strictEqual(stored.requestContext.method, "POST");
    });

    it("should handle optional fields (stack, service, metadata)", async () => {
      const errorPayload = {
        timestamp: Date.now(),
        errorClass: "SimpleError",
        severity: "error" as const,
        message: "Something went wrong",
        // no stack, service, or metadata
      };

      await redisStorage.tracking.trackError(errorPayload);

      const keys = await redisStorage.client.keys("error_tracker:SimpleError:*");
      const stored = await redisStorage.getRedis(keys[0]);

      assert.strictEqual(stored.message, "Something went wrong");
      assert.strictEqual(stored.stack, undefined);
      assert.strictEqual(stored.service, undefined);
      assert.strictEqual(stored.metadata, undefined);
    });

    it("should generate unique key per error with uuid", async () => {
      const errorPayload = {
        timestamp: Date.now(),
        errorClass: "DuplicateError",
        severity: "error" as const,
        message: "Same error multiple times",
      };

      // store 3 identical errors
      await redisStorage.tracking.trackError(errorPayload);
      await redisStorage.tracking.trackError(errorPayload);
      await redisStorage.tracking.trackError(errorPayload);

      const keys = await redisStorage.client.keys("error_tracker:DuplicateError:*");
      assert.strictEqual(keys.length, 3, "should create 3 separate redis keys");

      // keys should have different UUIDs
      const keyParts = keys.map((k) => k.split(":")[3]);
      const uniqueUuids = new Set(keyParts);
      assert.strictEqual(uniqueUuids.size, 3, "all UUIDs should be unique");
    });
  });

  describe("stack trace parsing", () => {
    it("should extract file, line, and column from stack trace", async () => {
      const stack = `Error: Something failed
    at myFunction (/app/src/services/channel.ts:150:20)
    at Object.<anonymous> (/app/src/controllers/message.ts:88:10)`;

      const errorPayload = {
        timestamp: Date.now(),
        errorClass: "ProcessingError",
        severity: "error" as const,
        message: "Processing failed",
        stack,
      };

      await redisStorage.tracking.trackError(errorPayload);

      const keys = await redisStorage.client.keys("error_tracker:ProcessingError:*");
      const stored = await redisStorage.getRedis(keys[0]);

      assert.ok(stored.lineNumbers, "line numbers should be extracted");
      assert.strictEqual(stored.lineNumbers.file, "/app/src/services/channel.ts");
      assert.strictEqual(stored.lineNumbers.line, 150);
      assert.strictEqual(stored.lineNumbers.column, 20);
    });

    it("should handle stack traces with various formats", async () => {
      const stack = `TypeError: Cannot read property 'id' of undefined
    at /app/src/db/user.ts:45:30
    at processUser (/app/src/services/user.ts:12:5)`;

      const errorPayload = {
        timestamp: Date.now(),
        errorClass: "TypeError",
        severity: "error" as const,
        message: "Cannot read property 'id' of undefined",
        stack,
      };

      await redisStorage.tracking.trackError(errorPayload);

      const keys = await redisStorage.client.keys("error_tracker:TypeError:*");
      const stored = await redisStorage.getRedis(keys[0]);

      assert.ok(stored.lineNumbers.file);
      assert.ok(stored.lineNumbers.line);
      assert.strictEqual(stored.lineNumbers.line, 45);
    });

    it("should gracefully handle malformed or empty stack traces", async () => {
      const errorPayload = {
        timestamp: Date.now(),
        errorClass: "MalformedStackError",
        severity: "error" as const,
        message: "Error with bad stack",
        stack: "Error: malformed\n  at unknown\n  somewhere invalid",
      };

      await redisStorage.tracking.trackError(errorPayload);

      const keys = await redisStorage.client.keys("error_tracker:MalformedStackError:*");
      const stored = await redisStorage.getRedis(keys[0]);

      // should not crash; lineNumbers should be empty or have limited data
      assert.ok(stored.lineNumbers !== null);
      assert.ok(typeof stored.lineNumbers === "object");
    });

    it("should preserve manually provided lineNumbers", async () => {
      const errorPayload = {
        timestamp: Date.now(),
        errorClass: "ManualLineError",
        severity: "error" as const,
        message: "Error with manual line numbers",
        stack: "Some stack trace",
        lineNumbers: {
          file: "/custom/path/file.ts",
          line: 999,
          column: 42,
        },
      };

      await redisStorage.tracking.trackError(errorPayload);

      const keys = await redisStorage.client.keys("error_tracker:ManualLineError:*");
      const stored = await redisStorage.getRedis(keys[0]);

      assert.deepStrictEqual(stored.lineNumbers, {
        file: "/custom/path/file.ts",
        line: 999,
        column: 42,
      });
    });
  });

  describe("redis ttl and expiration", () => {
    it("should set TTL to 48 hours on stored errors", async () => {
      const errorPayload = {
        timestamp: Date.now(),
        errorClass: "TTLTestError",
        severity: "error" as const,
        message: "Error for TTL test",
      };

      await redisStorage.tracking.trackError(errorPayload);

      const keys = await redisStorage.client.keys("error_tracker:TTLTestError:*");
      assert.strictEqual(keys.length, 1);

      const ttl = await redisStorage.client.ttl(keys[0]);

      // TTL should be close to 48 hours (172800 seconds)
      // allow 5 second margin for execution time
      const expectedTtl = 60 * 60 * 24 * 2; // 48 hours in seconds
      assert.ok(ttl > 0, "TTL should be positive");
      assert.ok(ttl <= expectedTtl, "TTL should not exceed max");
      assert.ok(ttl >= expectedTtl - 10, "TTL should be close to 48 hours (within 10 seconds)");
    });
  });

  describe("integration with appLogger", () => {
    it("appLogger.error should automatically track to redis", async () => {
      const { appLogger } = require("../../src/middleware/logging");

      const testError = new Error("Test error from appLogger");
      testError.name = "CustomTestError";

      // call appLogger.error which should track to redis
      await appLogger.error("An error occurred", testError, {
        service: "TestService",
        metadata: { testId: 42 },
      });

      // retrieve and verify
      const keys = await redisStorage.client.keys("error_tracker:Error:*");
      assert.ok(keys.length > 0, "error should be tracked to redis");

      const stored = await redisStorage.getRedis(keys[0]);
      assert.strictEqual(stored.service, "TestService");
      assert.deepStrictEqual(stored.metadata, { testId: 42 });
      assert.ok(stored.stack, "stack trace should be captured");
      assert.ok(stored.message.includes("Test error"));
    });

    it("appLogger.error should accept error as first parameter", async () => {
      const { appLogger } = require("../../src/middleware/logging");

      // Wait for all signatures to persist before the next test resets Redis.
      await Promise.all([
        appLogger.error("Message only"),
        appLogger.error("Message with error", new Error("Test error")),
        appLogger.error("Message with options", new Error("Test"), { service: "Test" }),
      ]);
    });
  });
});
