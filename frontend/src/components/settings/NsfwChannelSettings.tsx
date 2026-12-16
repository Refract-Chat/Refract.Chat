import { useId } from "react";
import { usePreferences } from "../../contexts/PreferencesContext";
import { Switch } from "../ui/switch";
import { InfoHint } from "../ui/info-hint";

/** The same account preference the 18+ channel warning's own checkbox saves. */
export function NsfwChannelSettings() {
  const { preferences, updatePreferences } = usePreferences();
  const id = useId();

  return (
    <section className="mb-6 rounded-xl border border-border bg-card p-5">
      <div className="flex items-center justify-between gap-6">
        <div className="space-y-1">
          <div className="flex items-center">
            <h3 id={`${id}-label`} className="font-medium text-foreground">
              Always show 18+ channels
            </h3>
            <InfoHint>Skip NSFW warnings. Turn off to ask each time you open an 18+ channel.</InfoHint>
          </div>
        </div>
        <Switch
          aria-label="Always show 18+ channels"
          aria-describedby={`${id}-description`}
          checked={!!preferences.alwaysShowNsfwChannels}
          onCheckedChange={(checked) => updatePreferences({ alwaysShowNsfwChannels: checked })}
        />
      </div>
    </section>
  );
}
