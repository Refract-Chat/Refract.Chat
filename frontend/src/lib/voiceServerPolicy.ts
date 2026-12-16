/**
 * Calls on a voice server this page was not served for.
 *
 * The page's Content-Security-Policy lists the voice servers it may connect to:
 * this instance's, and those of the instances it federates with. It is fixed
 * when the page loads, so a page open since before its instance met another
 * one cannot connect to that instance's voice server, however often it tries:
 * the browser refuses the connection before it leaves. A page loaded now is
 * served a policy that names it, so the answer is to load the page again and
 * carry on joining; LivekitContext does that with what is here.
 *
 * Nothing here applies to the desktop app, whose page has no such policy.
 */

/** The browser refused the connection to a voice server because the page's policy does not name it. */
export class VoiceServerBlockedError extends Error {
  serverUrl: string;

  constructor(serverUrl: string) {
    super("This page was opened before it could reach that server's calls. Reload the page, then join again.");
    this.name = "VoiceServerBlockedError";
    this.serverUrl = serverUrl;
  }
}

const HOST_SOURCE = /^(?:([a-z][a-z0-9+.-]*):\/\/)?(\*|(?:\*\.)?[^/:*]+|\[[^\]]+\])(?::(\d+|\*))?(?:\/.*)?$/i;
const DEFAULT_PORTS: Record<string, string> = { "ws:": "80", "http:": "80", "wss:": "443", "https:": "443" };

/** What a blocked connection is reported as: its address, or only its origin, depending on the browser. */
export function sameVoiceServer(blockedUri: string, serverUrl: string): boolean {
  try {
    const blocked = new URL(blockedUri);
    const server = new URL(serverUrl);
    // the client also asks the same host over http(s) why a connection failed; that is the same refusal
    return blocked.hostname === server.hostname && (blocked.port || "") === (server.port || "");
  } catch {
    return false;
  }
}

/**
 * Whether a Content-Security-Policy lets a page open a socket to `serverUrl`.
 * Reads `connect-src`, or `default-src` when there is none; no policy at all
 * allows everything. Only what a policy of ours can hold is understood:
 * schemes, hosts with an optional port or leading wildcard, and `*`.
 */
export function policyAllowsVoiceServer(policy: string | null | undefined, serverUrl: string): boolean {
  let server: URL;
  try {
    server = new URL(serverUrl);
  } catch {
    return false;
  }
  if (!policy?.trim()) return true;
  const directives = new Map<string, string[]>();
  for (const directive of policy.split(";")) {
    const [name, ...sources] = directive.trim().split(/\s+/);
    if (name && !directives.has(name.toLowerCase())) directives.set(name.toLowerCase(), sources);
  }
  const sources = directives.get("connect-src") ?? directives.get("default-src");
  if (!sources) return true;
  const port = server.port || DEFAULT_PORTS[server.protocol] || "";
  return sources.some((source) => {
    if (source === "*") return true;
    if (source.startsWith("'")) return false;
    if (/^[a-z][a-z0-9+.-]*:$/i.test(source)) return source.toLowerCase() === server.protocol;
    const match = HOST_SOURCE.exec(source);
    if (!match) return false;
    const [, scheme, host, sourcePort] = match;
    if (scheme && `${scheme.toLowerCase()}:` !== server.protocol) return false;
    const name = server.hostname.toLowerCase();
    const wanted = host.toLowerCase();
    const hostMatches = wanted === "*" || (wanted.startsWith("*.") ? name.endsWith(wanted.slice(1)) : wanted === name);
    if (!hostMatches) return false;
    if (sourcePort === "*") return true;
    return (sourcePort ?? (scheme ? DEFAULT_PORTS[`${scheme.toLowerCase()}:`] : port)) === port;
  });
}

/**
 * Watch for the browser refusing a connection to `serverUrl` under the page's
 * policy, while one is being made. `blocked` waits a moment first: the refusal
 * is reported in a task of its own, which may come after the failed connection.
 */
export function watchVoiceServerPolicy(serverUrl: string): { blocked: () => Promise<boolean>; stop: () => void } {
  let refused = false;
  const onViolation = (event: SecurityPolicyViolationEvent) => {
    const directive = event.effectiveDirective || event.violatedDirective || "";
    if (/^(connect|default)-src/.test(directive) && sameVoiceServer(event.blockedURI, serverUrl)) refused = true;
  };
  document.addEventListener("securitypolicyviolation", onViolation);
  return {
    blocked: async () => {
      if (!refused) await new Promise((resolve) => setTimeout(resolve, 50));
      return refused;
    },
    stop: () => document.removeEventListener("securitypolicyviolation", onViolation),
  };
}

const RELOADED_KEY = "voice_policy_reload";
/** One reload for a voice server is enough: a second refusal this soon after is shown, not reloaded for again. */
const RELOAD_ONCE_MS = 2 * 60 * 1000;

type ReloadDeps = {
  /** the policy a page loaded now would be served with, or undefined when it cannot be read */
  readPolicy: () => Promise<string | null | undefined>;
  storage: Pick<Storage, "getItem" | "setItem">;
  now: () => number;
  reload: () => void;
};

const browserDeps = (): ReloadDeps => ({
  readPolicy: async () => {
    const response = await fetch(`${window.location.origin}/`, { method: "HEAD", cache: "no-store" });
    return response.ok ? response.headers.get("content-security-policy") : undefined;
  },
  storage: window.sessionStorage,
  now: () => Date.now(),
  reload: () => window.location.reload(),
});

/**
 * Load the page again when that would let it reach `serverUrl`: a page loaded
 * now is served a policy naming the voice server, and this one has not already
 * been reloaded for it. `beforeReload` runs just before, to leave word of the
 * call to join once the page is back. Answers whether the page is reloading;
 * false leaves the caller to show the failure.
 */
export async function reloadForVoiceServer(
  serverUrl: string,
  beforeReload: () => void,
  deps: ReloadDeps = browserDeps(),
): Promise<boolean> {
  try {
    const host = new URL(serverUrl).host;
    const last = JSON.parse(deps.storage.getItem(RELOADED_KEY) ?? "null") as { host?: string; at?: number } | null;
    if (last?.host === host && typeof last.at === "number" && deps.now() - last.at < RELOAD_ONCE_MS) return false;
    const policy = await deps.readPolicy();
    // unreadable, or still not naming it: loading the page again would change nothing
    if (policy === undefined || !policyAllowsVoiceServer(policy, serverUrl)) return false;
    deps.storage.setItem(RELOADED_KEY, JSON.stringify({ host, at: deps.now() }));
    beforeReload();
    deps.reload();
    return true;
  } catch {
    return false;
  }
}
