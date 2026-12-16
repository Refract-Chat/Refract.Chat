import { useId, useState } from "react";
import * as RadioGroupPrimitive from "@radix-ui/react-radio-group";
import { Check, Sparkles } from "lucide-react";

import { usePreferences } from "../../contexts/PreferencesContext";
import { useUserLookup } from "../../hooks/useUsers";
import { useCurrentUser } from "../../hooks/useCurrentUser";
import {
  COLOR_THEME_CHOICES,
  SECRET_LENGTH,
  findColorTheme,
  secretProgress,
  themeAurora,
  type IColorThemeChoice,
} from "../../lib/colorThemes";
import { cn } from "../ui/utils";
import { InfoHint } from "../ui/info-hint";

const HIDDEN_NAMES = COLOR_THEME_CHOICES.filter((theme) => theme.hidden && !theme.requiresTurbo)
  .map((theme) => theme.name)
  .join(" and ");

const glass = (color: string, percent: number) => `color-mix(in srgb, ${color} ${percent}%, transparent)`;

/** A small Fusion window in a theme's colours: header, sidebar, messages, and the message box with its button. */
function ThemePreview({ theme }: { theme: IColorThemeChoice }) {
  const colors = theme.colors;
  const edge = `1px solid ${glass(colors["--foreground"], 14)}`;
  const line = (color: string, width: string) => (
    <span className="block h-[5px] rounded-full" style={{ width, background: color }} />
  );
  return (
    <span
      aria-hidden
      className="relative block aspect-video overflow-hidden rounded-lg"
      style={{ background: `${themeAurora(theme, "1")}, ${colors["--background"]}` }}>
      <span
        className="absolute inset-x-0 top-0 h-[14%]"
        style={{ background: glass(colors["--secondary"], 58), borderBottom: edge }}
      />
      <span
        className="absolute bottom-[8%] left-[4%] top-[22%] flex w-[24%] flex-col gap-[7%] rounded-md p-[5%]"
        style={{ background: glass(colors["--secondary"], 58), border: edge }}>
        <span className="block h-[5px] w-full rounded-full" style={{ background: colors["--accent"] }} />
        {line(glass(colors["--muted-foreground"], 70), "70%")}
        {line(glass(colors["--muted-foreground"], 70), "55%")}
      </span>
      <span className="absolute left-[34%] right-[6%] top-[25%] flex flex-col gap-[9px]">
        {line(glass(colors["--foreground"], 80), "72%")}
        {line(glass(colors["--muted-foreground"], 60), "50%")}
        {line(colors["--primary"], "34%")}
      </span>
      <span
        className="absolute bottom-[8%] left-[34%] right-[6%] h-[16%] rounded-md"
        style={{ background: glass(colors["--background"], 48), border: edge }}>
        <span
          className="absolute bottom-[22%] right-[4%] top-[22%] w-[18%] rounded-full"
          style={{ background: colors["--primary"] }}
        />
      </span>
    </span>
  );
}

/**
 * Ready-made colour themes, a click each. They follow the account to every
 * device, and a person's own colour CSS still applies over them.
 *
 * Picking the six shown themes in turn finds two hidden ones, which then stay
 * on offer for that account.
 */
export function ColorThemeSettings() {
  const { preferences, updatePreferences } = usePreferences();
  const { getUser } = useUserLookup();
  const currentUser = useCurrentUser();
  const turbo = currentUser && (getUser(currentUser.id) ?? currentUser).turbo === true;
  const selected = findColorTheme(preferences.colorTheme);
  // a hidden theme in use is always shown, so the choice it was made from stays visible
  const unlocked = preferences.colorThemesUnlocked === true || (selected.hidden === true && !selected.requiresTurbo);
  // how many of the six have been picked in turn on this visit
  const [progress, setProgress] = useState(0);
  const [found, setFound] = useState(false);
  const id = useId();

  const pick = (theme: IColorThemeChoice) => {
    const next = unlocked ? 0 : secretProgress(progress, theme.id);
    const finds = next === SECRET_LENGTH;
    setProgress(finds ? 0 : next);
    if (finds) setFound(true);
    updatePreferences({
      colorTheme: theme.id === "fusion" ? undefined : theme.id,
      ...(finds && { colorThemesUnlocked: true }),
    });
  };

  return (
    <section className="mb-6 space-y-3" aria-labelledby={`${id}-label`}>
      <div className="space-y-1">
        <div className="flex items-center">
          <h3 id={`${id}-label`} className="text-foreground/90 font-medium uppercase text-xs tracking-wider">
            Theme
          </h3>
          <InfoHint>A new look for Fusion in one click. It follows your account to every device.</InfoHint>
        </div>
      </div>

      {/* Radix checks a theme by clicking it, arrow keys included, so every pick reaches onClick */}
      <RadioGroupPrimitive.Root
        value={selected.id}
        aria-labelledby={`${id}-label`}
        aria-describedby={`${id}-description`}
        className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {COLOR_THEME_CHOICES.filter((theme) =>
          theme.requiresTurbo ? turbo || selected.id === theme.id : unlocked || !theme.hidden,
        ).map((theme) => (
          <RadioGroupPrimitive.Item
            key={theme.id}
            value={theme.id}
            onClick={() => pick(theme)}
            className={cn(
              "rounded-xl border border-border bg-card/40 p-1.5 text-left outline-none transition-colors hover:border-foreground/30 focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=checked]:border-primary data-[state=checked]:ring-2 data-[state=checked]:ring-primary/30",
              theme.hidden && found && "motion-safe:animate-in motion-safe:fade-in motion-safe:zoom-in-90 duration-700",
            )}>
            <ThemePreview theme={theme} />
            <span className="flex items-center justify-between gap-2 px-1 pt-1.5 text-sm font-medium text-foreground">
              {theme.name}
              <RadioGroupPrimitive.Indicator>
                <Check size={14} className="text-primary" aria-hidden />
              </RadioGroupPrimitive.Indicator>
            </span>
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>

      {/* always present, so the find is announced when it appears */}
      <p aria-live="polite" className={found ? "flex items-center gap-2 text-sm text-primary" : "sr-only"}>
        {found && (
          <>
            <Sparkles size={14} aria-hidden /> You found two hidden themes: {HIDDEN_NAMES}.
          </>
        )}
      </p>

      {preferences.colorCss?.trim() && (
        <p className="text-xs text-muted-foreground">Your colours below still apply over the theme.</p>
      )}
    </section>
  );
}
