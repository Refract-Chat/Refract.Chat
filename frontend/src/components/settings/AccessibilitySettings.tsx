import { Switch } from "../ui/switch";
import { useTheme } from "../../contexts/ThemeContext";
import { usePreferences } from "../../contexts/PreferencesContext";
import { TransparencySettings } from "./TransparencySettings";
import { InfoHint } from "../ui/info-hint";

export function AccessibilitySettings() {
  const { animationsEnabled, setAnimationsEnabled, reducedEffects, setReducedEffects } = useTheme();
  const { preferences, updatePreferences } = usePreferences();
  const autoplayGifs = preferences.autoplayGifs ?? true;
  const showProfileStyles = preferences.showProfileStyles ?? true;
  const playProfileAnimations = preferences.playProfileAnimations ?? true;
  const animateOtherProfiles = preferences.animateOtherProfiles ?? true;

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <TransparencySettings />
      <div className="space-y-1">
        <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Motion</h3>

        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Enable Animated Backgrounds</h4>
              <InfoHint>Disable this if you prefer a static background or want to save battery.</InfoHint>
            </div>
          </div>
          <Switch checked={animationsEnabled} onCheckedChange={setAnimationsEnabled} />
        </div>

        <div className="flex items-center justify-between pt-4">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Reduce visual effects</h4>
              <InfoHint>
                Turns off background blur and decorative animation, keeping the glass see-through. Try it if the app
                feels slow on this device. Follows your system&apos;s reduced motion setting until you change it.
              </InfoHint>
            </div>
          </div>
          <Switch aria-label="Reduce visual effects" checked={reducedEffects} onCheckedChange={setReducedEffects} />
        </div>

        <div className="flex items-center justify-between pt-4">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Autoplay GIFs</h4>
              <InfoHint>Play GIFs in messages automatically. When off, a GIF plays while you hover over it.</InfoHint>
            </div>
          </div>
          <Switch checked={autoplayGifs} onCheckedChange={(checked) => updatePreferences({ autoplayGifs: checked })} />
        </div>
      </div>

      <div className="space-y-1">
        <h3 className="text-foreground/90 font-medium uppercase text-xs tracking-wider mb-4">Profiles</h3>

        <div className="flex items-center justify-between">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Show custom profile CSS</h4>
              <InfoHint>
                <span className="block">
                  Show custom CSS on all profiles, including your own. Turn off to disable it everywhere; colours and
                  pictures stay visible. Your profile editor still previews your CSS.
                </span>
                <span className="mt-1 block">
                  Right-click a server or user to disable their CSS just for you. Those choices stay saved when you turn
                  this back on.
                </span>
              </InfoHint>
            </div>
          </div>
          <Switch
            aria-label="Show custom profile CSS"
            checked={showProfileStyles}
            onCheckedChange={(checked) => updatePreferences({ showProfileStyles: checked })}
          />
        </div>

        <div className="flex items-center justify-between pt-4">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Animate other people's profiles</h4>
              <InfoHint>
                Play GIF and video pictures while viewing their profile or while they speak. Pause everywhere else.
                Always off when your system asks for reduced motion.
              </InfoHint>
            </div>
          </div>
          <Switch
            aria-label="Animate other people's profiles"
            checked={animateOtherProfiles}
            onCheckedChange={(checked) => updatePreferences({ animateOtherProfiles: checked })}
          />
        </div>

        <div className="flex items-center justify-between pt-4">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Always animate their pictures</h4>
              <InfoHint>
                Play other people's GIF and video pictures everywhere, all the time, not just while viewing their
                profile or while they speak.
              </InfoHint>
            </div>
          </div>
          <Switch
            aria-label="Always animate other people's pictures"
            checked={animateOtherProfiles && !!preferences.alwaysAnimateOtherProfiles}
            disabled={!animateOtherProfiles}
            onCheckedChange={(checked) => updatePreferences({ alwaysAnimateOtherProfiles: checked })}
          />
        </div>

        <div className="flex items-center justify-between pt-4">
          <div>
            <div className="flex items-center">
              <h4 className="text-foreground font-medium">Play profile animations</h4>
              <InfoHint>Let profile CSS animate. Always off when your system asks for reduced motion.</InfoHint>
            </div>
          </div>
          <Switch
            checked={playProfileAnimations}
            disabled={!showProfileStyles}
            onCheckedChange={(checked) => updatePreferences({ playProfileAnimations: checked })}
          />
        </div>
      </div>
    </div>
  );
}
