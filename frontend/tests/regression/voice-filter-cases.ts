import type { VoiceFilterOptions } from "../../src/lib/voiceFilterSettings";

export const filterCases: { label: string; options: Partial<VoiceFilterOptions> }[] = [
  { label: "neutral", options: {} },
  { label: "higher pitch and resonance", options: { pitch: 6, resonance: 2 } },
  { label: "natural texture", options: { warmth: -5, breathiness: 100, quaver: 100 } },
  { label: "metallic", options: { pitch: -6, resonance: -1.5, robot: 80 } },
  { label: "upper limits", options: { pitch: 12, resonance: 4, warmth: 8, robot: 100, breathiness: 100, quaver: 100 } },
  { label: "lower limits", options: { pitch: -12, resonance: -4, warmth: -8 } },
];
