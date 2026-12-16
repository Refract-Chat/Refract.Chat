export type VoiceFilter = "off" | "custom";

export const VOICE_FILTER_CONTROLS = [
  { key: "pitch", label: "Pitch", min: -12, max: 12, step: 0.5, unit: "st", low: "Lower", high: "Higher" },
  {
    key: "resonance",
    label: "Resonance",
    min: -4,
    max: 4,
    step: 0.25,
    unit: "st",
    low: "Larger voice",
    high: "Smaller voice",
  },
  { key: "warmth", label: "Warmth", min: -8, max: 8, step: 0.5, unit: "dB", low: "Thinner", high: "Fuller" },
  { key: "robot", label: "Robotic effect", min: 0, max: 100, step: 1, unit: "%", low: "None", high: "Metallic" },
  { key: "breathiness", label: "Breathiness", min: 0, max: 100, step: 1, unit: "%", low: "None", high: "Airy" },
  { key: "quaver", label: "Quaver", min: 0, max: 100, step: 1, unit: "%", low: "Steady", high: "Trembling" },
] as const;

export type VoiceFilterOptions = Record<(typeof VOICE_FILTER_CONTROLS)[number]["key"], number>;

export const DEFAULT_VOICE_FILTER_OPTIONS: VoiceFilterOptions = {
  pitch: 0,
  resonance: 0,
  warmth: 0,
  robot: 0,
  breathiness: 0,
  quaver: 0,
};

// Old character preferences become editable controls; the characters are no
// longer exposed or used as runtime presets.
const LEGACY_OPTIONS: Record<string, Partial<VoiceFilterOptions>> = {
  granny: { pitch: 2, warmth: -3, breathiness: 43, quaver: 50 },
  oldMan: { warmth: -5, breathiness: 67, quaver: 70 },
  alien: { pitch: 3, resonance: 1.25, warmth: -1.5, robot: 100 },
  kid: { pitch: 4, warmth: -1.5 },
  robot: { pitch: -6, resonance: -1.5, warmth: -2, robot: 33 },
};

const isLegacy = (value: unknown): value is string => typeof value === "string" && Object.hasOwn(LEGACY_OPTIONS, value);

export const normalizeVoiceFilter = (value: unknown): VoiceFilter =>
  value === "custom" || isLegacy(value) ? "custom" : "off";

export function normalizeVoiceFilterOptions(value: unknown, previousFilter?: unknown): VoiceFilterOptions {
  const source = isLegacy(previousFilter)
    ? LEGACY_OPTIONS[previousFilter]
    : value !== null && typeof value === "object" && !Array.isArray(value)
      ? (value as Partial<VoiceFilterOptions>)
      : {};
  const options = { ...DEFAULT_VOICE_FILTER_OPTIONS };
  for (const control of VOICE_FILTER_CONTROLS) {
    const amount = source[control.key];
    if (typeof amount === "number" && Number.isFinite(amount)) {
      options[control.key] = Math.max(control.min, Math.min(control.max, amount));
    }
  }
  return options;
}
