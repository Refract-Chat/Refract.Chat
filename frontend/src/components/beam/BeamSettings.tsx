import { useEffect, useState } from "react";
import { api, isApiErrorResponse, type BeamLocation } from "@refract-chat/sdk";
import { usePreferences } from "../../contexts/PreferencesContext";
import { Input } from "../ui/input";
import { BeamCountrySelect } from "./BeamCountrySelect";
import { Switch } from "../ui/switch";
import { InfoHint } from "../ui/info-hint";

export function BeamSettings() {
  const { preferences, updatePreferences, version } = usePreferences();
  const selected = preferences.beamLocation;
  const enabled = preferences.beamEnabled ?? preferences.flickEnabled ?? true;
  const [countryCode, setCountryCode] = useState(selected?.countryCode ?? "AU");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<BeamLocation[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setCountryCode(selected?.countryCode ?? "AU");
    setQuery("");
    setResults([]);
  }, [version]);

  useEffect(() => {
    const name = query.trim();
    setResults([]);
    setError(null);
    if (name.length < 2) {
      setSearching(false);
      return;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const response = await api.instance.searchBeamLocations(countryCode, name, { signal: controller.signal });
        if (!controller.signal.aborted) setResults(response.locations);
      } catch (cause) {
        if (!controller.signal.aborted) {
          const code = isApiErrorResponse(cause) ? cause.code : undefined;
          const messages: Record<string, string> = {
            rate_limited: "Too many city searches. Wait a minute, then try again.",
            unauthorized: "Your session has expired. Sign in again to search cities.",
            invalid_token: "Your session has expired. Sign in again to search cities.",
            insufficient_permissions: "The server denied city search. Contact your instance administrator.",
            not_found: "City search is missing from this server. Ask the administrator to update the backend.",
            location_provider_unavailable: "The server could not reach the city search service. Try again shortly.",
          };
          setError(
            messages[code ?? ""] ?? "City search failed. Check your connection or contact your instance administrator.",
          );
        }
      } finally {
        if (!controller.signal.aborted) setSearching(false);
      }
    }, 350);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [countryCode, query, attempt]);

  const choose = (location: BeamLocation) => {
    updatePreferences({ beamLocation: location }, { immediate: true });
    setCountryCode(location.countryCode);
    setQuery("");
    setResults([]);
  };

  return (
    <section className="mb-8 space-y-3">
      <div className="rounded-xl bg-foreground/5 p-4 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center">
              <label htmlFor="beam-enabled" className="font-medium">
                Beam companion
              </label>
              <InfoHint>Beam's moods follow the live weather in your chosen city.</InfoHint>
            </div>
          </div>
          <Switch
            id="beam-enabled"
            checked={enabled}
            onCheckedChange={(beamEnabled) => updatePreferences({ beamEnabled })}
          />
        </div>
        <div className="border-t border-foreground/10 pt-4 space-y-3">
          <div>
            <div className="flex items-center">
              <p className="text-sm font-medium">Weather location</p>
              <InfoHint label="About the weather location">
                Beam and your Home greeting follow the weather here. Until you choose a city, Beam shows Perth's and
                Home goes by the time of day.
              </InfoHint>
            </div>
            <p className="mt-1 text-xs text-foreground/60">
              Current city:{" "}
              {selected
                ? `${selected.name}${selected.admin1 ? `, ${selected.admin1}` : ""}, ${selected.country}`
                : "Perth, Australia"}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor="beam-country" className="text-xs font-medium">
                Country or territory
              </label>
              <BeamCountrySelect
                value={countryCode}
                onValueChange={(code) => {
                  setCountryCode(code);
                  setQuery("");
                }}
              />
            </div>
            <div className="space-y-1.5">
              <label htmlFor="beam-city" className="text-xs font-medium">
                City
              </label>
              <Input
                id="beam-city"
                autoComplete="off"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search for a city"
                aria-describedby="beam-city-status"
              />
            </div>
          </div>
          {query.trim().length >= 2 && (
            <div
              className="rounded-md border border-foreground/10 bg-background/80 p-1 max-h-56 overflow-y-auto"
              aria-label="Matching cities">
              {results.map((location) => (
                <button
                  type="button"
                  key={location.id}
                  onClick={() => choose(location)}
                  className="w-full rounded px-3 py-2 text-left text-sm hover:bg-foreground/10 focus-visible:bg-foreground/10 focus-visible:outline-none">
                  {location.name}
                  {location.admin1 ? `, ${location.admin1}` : ""} · {location.country}
                </button>
              ))}
              <p id="beam-city-status" className="px-3 py-2 text-xs text-foreground/60" role="status">
                {searching
                  ? "Searching cities…"
                  : error
                    ? error
                    : results.length
                      ? "Choose a city to save it."
                      : "No matching cities found."}
              </p>
            </div>
          )}
          {error && (
            <button type="button" onClick={() => setAttempt((value) => value + 1)} className="text-xs underline">
              Retry city search
            </button>
          )}
          {countryCode !== (selected?.countryCode ?? "AU") && (
            <p className="text-xs text-foreground/60">Choose a city to apply this country to Beam's weather.</p>
          )}
          <div className="flex items-center justify-between gap-3 pt-2">
            <span className="text-sm font-medium" id="beam-temperature-unit">
              Temperature
            </span>
            <div
              className="inline-flex rounded-lg border border-foreground/10 bg-background/50 p-1"
              role="group"
              aria-labelledby="beam-temperature-unit">
              {(["celsius", "fahrenheit"] as const).map((unit) => (
                <button
                  key={unit}
                  type="button"
                  aria-pressed={(preferences.beamTemperatureUnit ?? "celsius") === unit}
                  onClick={() => updatePreferences({ beamTemperatureUnit: unit }, { immediate: true })}
                  className="rounded-md px-3 py-1.5 text-sm text-foreground/60 aria-pressed:bg-foreground/10 aria-pressed:text-foreground focus-visible:outline focus-visible:outline-2">
                  {unit === "celsius" ? "°C Celsius" : "°F Fahrenheit"}
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
      <p className="px-4 text-xs text-foreground/50">
        Weather and city search by{" "}
        <a href="https://open-meteo.com/" target="_blank" rel="noreferrer" className="underline hover:text-foreground">
          Open-Meteo
        </a>
        . Weather updates every 15 minutes.
      </p>
    </section>
  );
}
