import { useMemo } from "react";
import { SPELLCHECK_LANGUAGES } from "@refract-chat/sdk";

import { usePreferences } from "../../contexts/PreferencesContext";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { resolveSpellcheckLanguage, SPELLCHECK_LANGUAGE_LABELS } from "../../lib/spelling";
import { InfoHint } from "../ui/info-hint";

const AUTOMATIC = "automatic";

/**
 * Spellchecking in the composer: on or off, and which English it checks.
 * The same two choices are in the composer's right-click menu.
 */
export function SpellcheckSettings() {
  const { preferences, updatePreferences } = usePreferences();
  const enabled = preferences.spellcheck ?? true;
  const automatic = useMemo(() => resolveSpellcheckLanguage(undefined, navigator.languages ?? []), []);

  return (
    <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="space-y-4">
        <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Spellcheck</h3>
        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Check spelling as you type</h4>
              <InfoHint>
                Underline misspelt words in the message box, and right-click one for corrections. Words are checked
                against a dictionary that comes with Refract, so what you type never leaves your device to be checked.
              </InfoHint>
            </div>
          </div>
          <Switch
            checked={enabled}
            onCheckedChange={(checked) => updatePreferences({ spellcheck: checked })}
            aria-label="Check spelling as you type"
          />
        </div>

        <div className="flex items-center justify-between gap-4">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Dictionary</h4>
              <InfoHint>Which English to check against. Automatic follows your browser's language.</InfoHint>
            </div>
          </div>
          <Select
            disabled={!enabled}
            value={preferences.spellcheckLanguage ?? AUTOMATIC}
            onValueChange={(value) =>
              updatePreferences({
                spellcheckLanguage: SPELLCHECK_LANGUAGES.find((language) => language === value),
              })
            }>
            <SelectTrigger
              className="w-56 shrink-0 bg-foreground/5 border-foreground/10 text-foreground h-10"
              aria-label="Spellcheck dictionary">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="bg-popover/95 border-foreground/15 text-foreground">
              <SelectItem value={AUTOMATIC} className="focus:bg-foreground/20 focus:text-foreground">
                Automatic ({SPELLCHECK_LANGUAGE_LABELS[automatic]})
              </SelectItem>
              {SPELLCHECK_LANGUAGES.map((language) => (
                <SelectItem key={language} value={language} className="focus:bg-foreground/20 focus:text-foreground">
                  {SPELLCHECK_LANGUAGE_LABELS[language]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
    </div>
  );
}
