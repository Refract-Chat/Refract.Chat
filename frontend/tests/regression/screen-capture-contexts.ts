export const streamingLimits = {
  screenShareMaxBitrate: 9_000_000,
  cameraMaxBitrate: 3_000_000,
  audioMaxBitrate: 192_000,
};

export const preferences: Record<string, unknown> = {};
export const useFixtureData = () => ({ streamingLimits });
export const usePreferences = () => ({
  preferences,
  isLoaded: true,
  version: 1,
  updatePreferences(next: Record<string, unknown>) {
    Object.assign(preferences, next);
  },
});
// src/hooks/useInstanceConfig: the instance settings this fixture gives its data
export const useInstanceConfig = () => useFixtureData();
