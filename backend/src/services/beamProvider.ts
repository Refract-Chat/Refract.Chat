import { Agent, fetch as providerFetch } from "undici";

// The production container can reach Open-Meteo over IPv4, but Node's automatic
// address-family selection times out. Scope the workaround to Beam, not global fetch.
const beamConnectionOptions = { family: 4, autoSelectFamily: false, timeout: 8000 };
const beamDispatcher = new Agent({ connect: beamConnectionOptions });

export type BeamProviderFetch = (
  url: string,
  init: { signal: AbortSignal },
) => Promise<Pick<Response, "ok" | "status" | "json">>;

// Use fetch and Agent from the same package: Node versions can bundle a different
// dispatcher interface. Caller cancellation and normal TLS verification are retained.
export const fetchBeamProvider: BeamProviderFetch = (url, init) =>
  providerFetch(url, { ...init, dispatcher: beamDispatcher });
