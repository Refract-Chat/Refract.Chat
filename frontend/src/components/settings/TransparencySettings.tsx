import { useId } from "react";
import { usePreferences } from "../../contexts/PreferencesContext";
import { useTheme } from "../../contexts/ThemeContext";
import { Slider } from "../ui/slider";
import { Switch } from "../ui/switch";
import { InfoHint } from "../ui/info-hint";

/** Reduce transparency and the glass slider it overrides, kept together under Accessibility. */
export function TransparencySettings() {
  const { reducedTransparency, setReducedTransparency, glassTransparency, setGlassTransparency } = useTheme();
  const { preferences, updatePreferences } = usePreferences();
  const id = useId();
  const followsSystem = preferences.reduceTransparency === undefined;

  return (
    <section className="mb-6 space-y-3 rounded-xl border border-border bg-card p-5">
      <div className="flex items-center justify-between gap-6">
        <div className="space-y-1">
          <div className="flex items-center">
            <h3 id={`${id}-label`} className="font-medium text-foreground">
              Reduce transparency
            </h3>
            <InfoHint>
              Use solid panels without see-through backgrounds or blur. Easier to read, with the same layout and
              colours.
            </InfoHint>
          </div>
        </div>
        <Switch
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-description`}
          checked={reducedTransparency}
          onCheckedChange={setReducedTransparency}
        />
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
        <p className="text-muted-foreground">
          {followsSystem ? "Following your system setting." : "Your choice is saved to your account."}
        </p>
        {!followsSystem && (
          <button
            type="button"
            className="rounded-sm text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
            onClick={() => updatePreferences({ reduceTransparency: undefined }, { immediate: true })}>
            Use system setting
          </button>
        )}
      </div>
      <div className="space-y-3 border-t border-border pt-4">
        <div className="flex items-baseline justify-between gap-4">
          <div className="flex items-center">
            <h3 className="font-medium text-foreground">Glass transparency</h3>
            <InfoHint id={`${id}-glass-description`}>
              {reducedTransparency
                ? "Turn off Reduce transparency to see through the glass."
                : "How see-through panels, menus and the window are. All the way leaves clear glass: just the blur and its edges, with your desktop showing through in the desktop app."}
            </InfoHint>
          </div>
          {/* the slider announces its own value */}
          <span className="text-xs tabular-nums text-muted-foreground" aria-hidden>
            {Math.round(glassTransparency)}%
          </span>
        </div>
        <Slider
          value={[glassTransparency]}
          onValueChange={([percent]) => setGlassTransparency(percent)}
          min={0}
          max={100}
          step={1}
          disabled={reducedTransparency}
          aria-label="Glass transparency"
          aria-describedby={`${id}-glass-description`}
        />
        <div className="flex justify-between text-xs text-muted-foreground" aria-hidden>
          <span>Frosted</span>
          <span>Clear</span>
        </div>
      </div>
    </section>
  );
}
