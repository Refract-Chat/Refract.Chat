import { createHash, randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, unlink } from "node:fs/promises";
import path from "node:path";
import { decode } from "jsonwebtoken";
import {
  PUSH_RELAY_HEADERS,
  pushRelayRegistrationSigningString,
  pushRelaySigningString,
  type IInstancePushRelayResponse,
  type IPushRelayCredential,
  type IPushRelayRegistration,
  type IPushRelayRegistrationResponse,
  type IPushRelayRequest,
  type IPushRelayResponse,
} from "@refract-chat/sdk";
import FederationKeys from "../federation/keys";
import ConfigLibrary from "../lib/config";
import { INSTANCE_DOMAIN, isDevelopment } from "../lib/const";
import { ApplicationError } from "../lib/applicationError";

interface RelayState {
  version: 1;
  relayUrl: string;
  keyFingerprint: string;
  submitted: boolean;
  registration: IPushRelayRegistration;
  credential: IPushRelayCredential | null;
}

const fingerprint = () => createHash("sha256").update(FederationKeys.publicKey()).digest("hex");
const failure = (message: string, status = 400) => new ApplicationError("invalid_parameters", message, status);

class RelayResponseError extends ApplicationError {
  constructor(
    public relayCode: string,
    message: string,
    status: number,
  ) {
    super("invalid_parameters", message, status);
  }
}

/**
 * A push the relay refused, or that could not reach it. `retryable` only when
 * the relay refused before sending anything, so a retry cannot notify twice.
 */
export class PushRelayError extends Error {
  constructor(
    public code: string,
    public status: number,
    public retryable: boolean,
    public retryAfterSeconds?: number,
  ) {
    super(`push relay: ${code}`);
  }
}

/** Refusals the relay documents as happening before anything is sent. */
const RETRYABLE_REFUSALS = new Set(["redis_unavailable", "service_unavailable"]);

/** How long the sending credential is reused before the state file is read again. */
const CREDENTIAL_CACHE_MS = 60_000;

/** Enrollment and private credential storage. Only metadata is returned through instance administration. */
export default class PushRelayService {
  private static pending: Promise<unknown> = Promise.resolve();
  private static cachedCredential: { at: number; credential: IPushRelayCredential | null } | null = null;

  private static config() {
    let url: URL;
    try {
      url = new URL(process.env.PUSH_RELAY_URL || "https://relay.refract.chat");
    } catch {
      throw failure("PUSH_RELAY_URL must be the relay's HTTPS origin.");
    }
    if (
      (url.protocol !== "https:" &&
        !(isDevelopment() && url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname))) ||
      url.username ||
      url.password ||
      url.pathname !== "/" ||
      url.search ||
      url.hash
    )
      throw failure("PUSH_RELAY_URL must be an HTTPS origin (loopback HTTP is allowed in development).");
    if (!INSTANCE_DOMAIN) throw failure("Set BASE_DOMAIN before registering this instance.");
    const file = path.resolve(path.dirname(ConfigLibrary.getFederationConfig().privateKeyPath), "push-relay.json");
    return { relayUrl: url.origin, file, instance: INSTANCE_DOMAIN, keyFingerprint: fingerprint() };
  }

  private static async read(): Promise<RelayState | null> {
    const config = this.config();
    try {
      const state: RelayState = JSON.parse(await readFile(config.file, "utf8"));
      if (state.version !== 1 || !state.registration || typeof state.registration.id !== "string") throw new Error();
      // A relay/key change needs a new request and approval, rather than delivering an old credential to a new relay.
      if (
        state.relayUrl !== config.relayUrl ||
        state.keyFingerprint !== config.keyFingerprint ||
        state.registration.instance !== config.instance
      )
        return null;
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
      throw failure("Could not read the private push relay state file. Check its permissions and contents.", 503);
    }
  }

  private static async save(state: RelayState) {
    this.cachedCredential = null;
    const { file } = this.config();
    const directory = path.dirname(file);
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
      await mkdir(directory, { recursive: true, mode: 0o700 });
      const handle = await open(temporary, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify(state) + "\n");
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temporary, file);
      // Windows cannot open directories through fs.open. The file itself is
      // synced above on every platform; POSIX also persists the rename's directory entry.
      if (process.platform !== "win32") {
        const parent = await open(directory, "r");
        try {
          await parent.sync();
        } finally {
          await parent.close();
        }
      }
    } catch {
      throw failure(
        "Could not save the private push relay state file. Check that its directory is writable and persistent.",
        503,
      );
    } finally {
      await unlink(temporary).catch(() => {});
    }
  }

  private static serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation, operation);
    this.pending = result.catch(() => {});
    return result;
  }

  private static async remote(
    method: string,
    endpoint: string,
    input?: unknown,
  ): Promise<IPushRelayRegistrationResponse> {
    const { relayUrl, instance } = this.config();
    const body = input === undefined ? "" : JSON.stringify(input);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomUUID();
    const signature = FederationKeys.sign(
      pushRelayRegistrationSigningString({
        method,
        path: endpoint,
        instance,
        audience: relayUrl,
        timestamp,
        nonce,
        bodyHash: createHash("sha256").update(body).digest("hex"),
      }),
    );
    let response: globalThis.Response;
    try {
      response = await fetch(new URL(endpoint, relayUrl), {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(10000),
        headers: {
          "Content-Type": "application/json",
          [PUSH_RELAY_HEADERS.instance]: instance,
          [PUSH_RELAY_HEADERS.timestamp]: timestamp,
          [PUSH_RELAY_HEADERS.nonce]: nonce,
          [PUSH_RELAY_HEADERS.signature]: signature,
        },
        body: body || undefined,
      });
    } catch {
      throw failure("Could not reach the push relay. Try checking again shortly.", 503);
    }
    let result;
    try {
      result = await response.json();
    } catch {
      throw failure("The push relay returned an invalid response.", 503);
    }
    if (!response.ok || !result.success) {
      const messages: Record<string, string> = {
        rate_limited: "The push relay is limiting registration requests. Try again in a minute.",
        registration_not_found: "The relay no longer has this request. Submit a new registration.",
        invalid_signature:
          "The relay could not verify this instance's identity signature. Check the relay URL and server clock.",
        credential_unavailable: "This approval cannot be claimed. Check its status or request a new registration.",
        registration_conflict: "The request changed on the relay. Check its status and try again.",
      };
      throw new RelayResponseError(
        result.error?.code ?? "service_unavailable",
        messages[result.error?.code] || "The push relay refused the request. Check its status and try again.",
        response.status === 429 ? 429 : 503,
      );
    }
    const registration = result.registration;
    const expectedId = /^\/api\/v1\/registrations\/([^/]+)/.exec(endpoint)?.[1];
    if (
      !registration ||
      !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(registration.id) ||
      registration.instance !== instance ||
      (expectedId && registration.id !== expectedId) ||
      registration.keyFingerprint !== fingerprint() ||
      !["pending", "approved", "active", "denied", "expired", "revoked"].includes(registration.status)
    )
      throw failure("The relay registration response does not match this instance.", 503);
    return result;
  }

  private static validateCredential(credential: IPushRelayCredential, registration: IPushRelayRegistration) {
    const config = this.config();
    const claims =
      credential && typeof credential.token === "string" && credential.token.length < 4096
        ? decode(credential.token)
        : null;
    if (
      !claims ||
      typeof claims === "string" ||
      claims.sub !== config.instance ||
      claims.iss !== config.relayUrl ||
      claims.aud !== config.relayUrl ||
      claims.keyHash !== config.keyFingerprint ||
      claims.jti !== registration.tokenId ||
      claims.exp !== Math.floor(Date.parse(registration.expiresAt!) / 1000) ||
      credential.tokenId !== registration.tokenId ||
      credential.instance !== config.instance ||
      credential.issuer !== config.relayUrl ||
      credential.expiresAt !== registration.expiresAt ||
      Date.parse(credential.expiresAt) <= Date.now() ||
      credential.requestsPerMinute !== registration.requestsPerMinute ||
      credential.devicesPerMinute !== registration.devicesPerMinute
    )
      throw failure("The relay credential does not match this instance and approval.", 503);
  }

  private static view(state: RelayState | null): IInstancePushRelayResponse {
    const { relayUrl, instance, keyFingerprint } = this.config();
    const usable =
      state?.credential &&
      Date.parse(state.credential.expiresAt) > Date.now() &&
      !(
        state.registration.tokenId === state.credential.tokenId &&
        ["revoked", "expired"].includes(state.registration.status)
      );
    return {
      success: true,
      relayUrl,
      instance,
      keyFingerprint,
      credentialConfigured: !!usable,
      credentialExpiresAt: state?.credential?.expiresAt ?? null,
      registration: state?.submitted ? state.registration : null,
    };
  }

  static async getStatus() {
    return this.view(await this.read());
  }

  private static async submit(state: RelayState) {
    const result = await this.remote("POST", "/api/v1/registrations", {
      id: state.registration.id,
      instance: this.config().instance,
      publicKey: FederationKeys.publicKey(),
    });
    state.registration = result.registration;
    state.submitted = true;
    await this.save(state);
  }

  static register() {
    return this.serial(async () => {
      const config = this.config();
      let state = await this.read();
      if (!state || (state.submitted && !["pending", "approved"].includes(state.registration.status))) {
        state = {
          version: 1,
          relayUrl: config.relayUrl,
          keyFingerprint: config.keyFingerprint,
          submitted: false,
          credential: state?.credential ?? null,
          registration: {
            id: randomUUID(),
            instance: config.instance,
            keyFingerprint: config.keyFingerprint,
            status: "pending",
            createdAt: new Date().toISOString(),
            decidedAt: null,
            reason: null,
            tokenId: null,
            expiresAt: null,
            requestsPerMinute: null,
            devicesPerMinute: null,
          },
        };
        // Persist the request id before network I/O so a lost response can be retried safely.
        await this.save(state);
      }
      await this.submit(state);
      return this.view(state);
    });
  }

  static check() {
    return this.serial(async () => {
      const state = await this.read();
      if (!state) return this.view(null);
      if (!state.submitted) await this.submit(state);
      const endpoint = `/api/v1/registrations/${state.registration.id}`;
      try {
        state.registration = (await this.remote("GET", endpoint)).registration;
      } catch (error) {
        if (!(error instanceof RelayResponseError) || error.relayCode !== "registration_not_found") throw error;
        state.registration = {
          ...state.registration,
          status: "expired",
          reason: "The relay no longer has this request. Request new approval.",
        };
        await this.save(state);
        return this.view(state);
      }
      await this.save(state);
      if (state.registration.status === "approved") {
        if (!state.credential || state.credential.tokenId !== state.registration.tokenId) {
          const claim = await this.remote("POST", endpoint + "/claim");
          this.validateCredential(claim.credential!, claim.registration);
          state.credential = claim.credential!;
          state.registration = claim.registration;
          // Acknowledgement happens only after the credential and directory entries have reached disk.
          await this.save(state);
        }
        state.registration = (
          await this.remote("POST", endpoint + "/ack", { tokenId: state.credential.tokenId })
        ).registration;
        await this.save(state);
      }
      return this.view(state);
    });
  }

  /** Internal sender integration: the JWT stays on the server and still requires the identity signature. */
  static async getCredential(): Promise<IPushRelayCredential | null> {
    const state = await this.read();
    return this.view(state).credentialConfigured ? state!.credential : null;
  }

  /** The credential pushes are sent with, read from disk at most once a minute. */
  private static async sendingCredential(): Promise<IPushRelayCredential | null> {
    const cached = this.cachedCredential;
    if (cached && Date.now() - cached.at < CREDENTIAL_CACHE_MS) {
      if (!cached.credential || Date.parse(cached.credential.expiresAt) > Date.now()) return cached.credential;
    }
    const credential = await this.getCredential();
    this.cachedCredential = { at: Date.now(), credential };
    return credential;
  }

  /** Whether this instance can send pushes now: registered with a relay and holding a current credential. */
  static async isConfigured(): Promise<boolean> {
    try {
      return !!(await this.sendingCredential());
    } catch {
      return false;
    }
  }

  /**
   * Send a batch through the relay, signed as this instance: its relay-issued
   * JWT plus a signature from the identity key that JWT is pinned to. The relay
   * sees devices and ciphertext only. Throws PushRelayError for a refusal.
   */
  static async push(request: IPushRelayRequest): Promise<IPushRelayResponse> {
    const credential = await this.sendingCredential();
    if (!credential) throw new PushRelayError("not_configured", 503, false);
    const { relayUrl } = this.config();
    const path = "/api/v1/push";
    const body = JSON.stringify(request);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const nonce = randomUUID();
    const signature = FederationKeys.sign(
      pushRelaySigningString({
        method: "POST",
        path,
        instance: credential.instance,
        audience: credential.issuer,
        token: credential.token,
        timestamp,
        nonce,
        bodyHash: createHash("sha256").update(body).digest("hex"),
      }),
    );
    let response: globalThis.Response;
    try {
      response = await fetch(new URL(path, relayUrl), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(20000),
        headers: {
          Authorization: `Bearer ${credential.token}`,
          "Content-Type": "application/json",
          [PUSH_RELAY_HEADERS.instance]: credential.instance,
          [PUSH_RELAY_HEADERS.timestamp]: timestamp,
          [PUSH_RELAY_HEADERS.nonce]: nonce,
          [PUSH_RELAY_HEADERS.signature]: signature,
        },
        body,
      });
    } catch {
      // some devices may have been sent to before the connection dropped; the relay has no idempotency key
      throw new PushRelayError("relay_unreachable", 503, false);
    }
    let result: any;
    try {
      result = await response.json();
    } catch {
      throw new PushRelayError("invalid_response", 502, false);
    }
    if (!response.ok || !result?.success) {
      const code = typeof result?.error?.code === "string" ? result.error.code : "relay_error";
      const retryAfter = Number(response.headers.get("Retry-After"));
      throw new PushRelayError(
        code,
        response.status,
        RETRYABLE_REFUSALS.has(code),
        Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
      );
    }
    if (!Array.isArray(result.receipt?.results)) throw new PushRelayError("invalid_response", 502, false);
    return result as IPushRelayResponse;
  }
}
