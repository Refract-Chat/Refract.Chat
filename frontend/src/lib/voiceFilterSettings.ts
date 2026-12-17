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

export const normalizeVoiceFilter = (value: unknown): VoiceFilter => (value === "custom" ? "custom" : "off");

export function normalizeVoiceFilterOptions(value: unknown): VoiceFilterOptions {
  const source =
    value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Partial<VoiceFilterOptions>) : {};
  const options = { ...DEFAULT_VOICE_FILTER_OPTIONS };
  for (const control of VOICE_FILTER_CONTROLS) {
    const amount = source[control.key];
    if (typeof amount === "number" && Number.isFinite(amount)) {
      options[control.key] = Math.max(control.min, Math.min(control.max, amount));
    }
  }
  return options;
}
