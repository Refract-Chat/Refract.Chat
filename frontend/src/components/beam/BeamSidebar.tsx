import { usePreferences } from "../../contexts/PreferencesContext";
import { BeamCompanion } from "./BeamCompanion";
import { useBeamWeatherState } from "./useBeamWeather";

export function BeamSidebar({ open, isVoice = false }: { open: boolean; isVoice?: boolean }) {
  const { preferences, isLoaded } = usePreferences();
  const enabled = isLoaded && (preferences.beamEnabled ?? preferences.flickEnabled ?? true);
  const active = open || isVoice;
  const { weather, checked } = useBeamWeatherState(enabled && active, preferences.beamLocation?.id);
  return (
    <BeamCompanion
      enabled={enabled}
      weather={weather}
      waitingForWeather={!checked}
      temperatureUnit={preferences.beamTemperatureUnit}
      active={active}
      floating={!open && isVoice}
      still={preferences.disableAnimation || preferences.enableAnimation === false}
    />
  );
}
