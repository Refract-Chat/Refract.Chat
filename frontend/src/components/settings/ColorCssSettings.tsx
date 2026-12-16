import { useId, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Code } from "lucide-react";
import { MAX_COLOR_CSS_LENGTH, THEME_BASE_COLORS, THEME_SURFACES } from "@refract-chat/sdk";

import { usePreferences } from "../../contexts/PreferencesContext";
import { checkColorCss } from "../../lib/colorCss";
import { findColorTheme, type IColorThemeChoice } from "../../lib/colorThemes";
import { insertTextareaText } from "../../lib/textareaEditing";
import { cn } from "../ui/utils";
import { InfoHint } from "../ui/info-hint";

/** The base colours as CSS, with the theme's values where it sets them, to start editing from. */
function starterCss(theme: IColorThemeChoice) {
  const colors = theme.colors as Record<string, string | undefined>;
  return `:root {\n${THEME_BASE_COLORS.map(([name, fusion]) => `  ${name}: ${colors[name] ?? fusion};`).join("\n")}\n}\n`;
}

/**
 * Where people restyle Fusion's colours with their own CSS, over any colour
 * theme. Changes apply as they are typed and are saved to the account, so they
 * follow it to every device; nobody else sees them.
 */
export function ColorCssSettings() {
  const { preferences, updatePreferences } = usePreferences();
  const theme = findColorTheme(preferences.colorTheme);
  const starter = useMemo(() => starterCss(theme), [theme]);
  const value = preferences.colorCss ?? "";
  const onChange = (colorCss: string) => updatePreferences({ colorCss });
  const [showReference, setShowReference] = useState(false);
  const { dropped } = useMemo(() => checkColorCss(value), [value]);
  const id = useId();

  return (
    <section className="space-y-3" aria-labelledby={`${id}-label`}>
      <div className="space-y-1">
        <div className="flex items-center">
          <h3 id={`${id}-label`} className="text-foreground/90 font-medium uppercase text-xs tracking-wider">
            Your colours
          </h3>
          <InfoHint>
            Restyle Fusion&apos;s colours with your own CSS. It follows your account to every device, and only you see
            it. Set the colour variables on <code className="font-mono">:root</code>, or colour anything with your own
            selectors. Only colours apply: layout, sizes and animation stay as they are.
          </InfoHint>
        </div>
      </div>

      <textarea
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // indent rather than leave the box
          if (event.key !== "Tab" || event.shiftKey) return;
          event.preventDefault();
          insertTextareaText(event.currentTarget, "  ", onChange);
        }}
        maxLength={MAX_COLOR_CSS_LENGTH}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        placeholder={starter}
        aria-label="Your colour CSS"
        aria-describedby={`${id}-description`}
        rows={12}
        className="w-full resize-y rounded-lg border border-foreground/10 bg-black/30 p-3 font-mono text-xs leading-relaxed text-foreground placeholder:text-foreground/25 focus:border-foreground/30 focus:outline-none"
      />

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="tabular-nums text-foreground/45">
          {value.length.toLocaleString()} / {MAX_COLOR_CSS_LENGTH.toLocaleString()} characters
        </span>
        <div className="flex gap-3">
          {value.trim() ? (
            <button type="button" className="text-foreground/60 hover:text-foreground" onClick={() => onChange("")}>
              Back to {theme.name}&apos;s colours
            </button>
          ) : (
            <button
              type="button"
              className="text-foreground/60 hover:text-foreground"
              onClick={() => onChange(starter)}>
              Start from {theme.name}&apos;s colours
            </button>
          )}
          <button
            type="button"
            className="inline-flex items-center gap-1 text-foreground/60 hover:text-foreground"
            aria-expanded={showReference}
            onClick={() => setShowReference((shown) => !shown)}>
            {showReference ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            <Code size={12} /> Colour variables
          </button>
        </div>
      </div>

      {dropped.length > 0 && (
        <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200" role="status">
          Only colours apply, so these are left out: <span className="font-mono">{dropped.join(", ")}</span>
        </p>
      )}

      {showReference && (
        <div className="space-y-3 rounded-lg border border-foreground/10 bg-foreground/5 p-3 text-xs text-foreground/70">
          <dl className="grid grid-cols-[auto_auto_1fr] items-center gap-x-3 gap-y-1">
            {[...THEME_BASE_COLORS.map(([name, , description]) => [name, description]), ...THEME_SURFACES].map(
              ([name, description]) => (
                <div key={name} className="contents">
                  <span
                    className={cn(
                      "size-3 rounded-sm border border-foreground/20",
                      name === "--fusion-aurora" && "invisible",
                    )}
                    style={{ background: `var(${name})` }}
                    aria-hidden
                  />
                  <dt className="font-mono text-foreground/90">{name}</dt>
                  <dd>{description}</dd>
                </div>
              ),
            )}
          </dl>
          <p className="border-t border-foreground/10 pt-3">
            Cards and menus follow <code className="font-mono">--background</code>, and buttons and focus rings follow{" "}
            <code className="font-mono">--primary</code>. The glass surfaces fade further with Glass transparency, under
            Accessibility. A rule of your own may need <code className="font-mono">!important</code> to win over one of
            Fusion&apos;s.
          </p>
        </div>
      )}
    </section>
  );
}
