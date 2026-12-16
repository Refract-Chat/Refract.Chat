import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { usePreferences } from "../../contexts/PreferencesContext";
import { useHeldTrue } from "../../hooks/useHeldTrue";
import { usePrefersReducedMotion } from "../../hooks/usePrefersReducedMotion";
import { getAssetUrl, getStillUrl } from "../../lib/media";
import { compileProfileStyles, profileCssVariables, profileStylesEnabled, textToneFor } from "../../lib/profileStyle";
import { cn } from "../ui/utils";
import { PROFILE_LAYOUTS, type ProfileLayout } from "./layouts";
import {
  ProfileViewContext,
  type ProfileActions,
  type ProfileSurface,
  type ProfileTabId,
  type ProfileViewModel,
} from "./model";
import { ProfileSection } from "./sections";
import { isAnimatedProfileImage, ProfileMedia, SPEAKING_HOLD_MS } from "../ProfileMedia";

interface ProfileViewProps {
  model: ProfileViewModel;
  surface: ProfileSurface;
  /** which element the profile's CSS is scoped to; see profileScopeKey */
  scope: string;
  /** defaults to the surface's layout in layouts.ts */
  layout?: ProfileLayout;
  actions?: ProfileActions;
  initialTab?: ProfileTabId;
  /** the profile scrolls inside its frame, for the panel and the dialog */
  scrolls?: boolean;
  /** apply the profile's CSS whatever the viewer's preference, for its owner's own preview */
  forceStyles?: boolean;
  /** A call tile animates only while this person speaks. */
  speaking?: boolean;
  /** controls laid over the profile, out of reach of its CSS */
  controls?: { topEnd?: ReactNode; bottom?: ReactNode };
  className?: string;
  style?: CSSProperties;
}

const NO_ACTIONS: ProfileActions = {};

/** the height of an element's border box, kept current */
function useBorderBoxHeight(): [(element: HTMLElement | null) => void, number] {
  const [height, setHeight] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((element: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element) return;
    const measure = () => setHeight(Math.ceil(element.getBoundingClientRect().height));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    observer.current = new ResizeObserver(measure);
    observer.current.observe(element);
  }, []);
  useEffect(() => () => observer.current?.disconnect(), []);
  return [ref, height];
}

/**
 * A profile, drawn for one surface.
 *
 * The structure, from the outside in:
 *
 *   .profile-frame              positions the controls; not styleable by the profile
 *     <style>                   the profile's own CSS, scoped to the next element
 *     .profile-scope            the boundary: containment, isolation, clipping
 *       .profile                the root the profile's CSS starts from
 *         .profile-<region>     regions and their sections, from layouts.ts
 *     .profile-controls         message box, friend and block buttons
 *
 * The <style> sits beside the scope rather than in it: its rules only reach
 * inside the scope, so the stylesheet itself can never be made visible, which
 * would show whatever words its selectors contain. The controls are outside
 * for a similar reason: a profile cannot hide, cover or restyle the buttons
 * people use to message, friend or block its owner.
 */
export function ProfileView({
  model,
  surface,
  scope,
  layout = PROFILE_LAYOUTS[surface],
  actions = NO_ACTIONS,
  initialTab,
  scrolls = false,
  forceStyles = false,
  speaking = false,
  controls,
  className,
  style,
}: ProfileViewProps) {
  const { preferences } = usePreferences();
  const reducedMotion = usePrefersReducedMotion();
  const [controlsRef, controlsHeight] = useBorderBoxHeight();

  const showStyles =
    (forceStyles && model.isSelf) || profileStylesEnabled(preferences, model.userId, model.contextServerId);
  const allowAnimations = !reducedMotion && (preferences.playProfileAnimations ?? true);
  const css = useMemo(
    () => (showStyles ? compileProfileStyles(model.customCss, scope, allowAnimations) : null),
    [showStyles, model.customCss, scope, allowAnimations],
  );

  const themed = !!(model.primaryColor || model.accentColor);
  const animatedBackground = model.background && isAnimatedProfileImage(model.background);
  const tone = textToneFor([model.primaryColor, model.accentColor]);
  const variables = useMemo(
    () => ({
      ...profileCssVariables({
        // CSS cannot play a video picture, so custom CSS gets its still
        // Animated images are drawn by ProfileMedia. A raw GIF CSS background
        // would keep playing behind its paused canvas, visible through alpha.
        iconUrl: model.icon && isAnimatedProfileImage(model.icon) ? null : getStillUrl(model.icon),
        bannerUrl: model.banner && isAnimatedProfileImage(model.banner) ? null : getStillUrl(model.banner),
        backgroundUrl: animatedBackground ? null : getAssetUrl(model.background),
        primaryColor: model.primaryColor,
        accentColor: model.accentColor,
      }),
      ...(controls?.bottom ? { "--profile-controls-height": `${controlsHeight}px` } : {}),
    }),
    [model, controls?.bottom, controlsHeight, animatedBackground],
  );

  const speakingHeld = useHeldTrue(speaking, SPEAKING_HOLD_MS);
  const playMedia =
    model.isSelf ||
    ((preferences.animateOtherProfiles ?? true) &&
      (!!preferences.alwaysAnimateOtherProfiles || surface !== "call" || speakingHeld));
  const context = useMemo(
    () => ({ model, surface, actions, initialTab, playMedia }),
    [model, surface, actions, initialTab, playMedia],
  );

  return (
    <ProfileViewContext.Provider value={context}>
      <div className={cn("profile-frame", className)} data-surface={surface} style={style}>
        {css && <style>{css}</style>}
        <div
          className="profile-scope"
          // An enabled copy of this person's profile may be open elsewhere.
          // Remove the CSS scope here so its style tag cannot bypass this exclusion.
          data-profile-scope={showStyles ? scope : undefined}
          data-scrolls={scrolls || undefined}
          style={variables as CSSProperties}>
          <div
            className="profile"
            data-surface={surface}
            data-user-id={model.userId}
            data-shape={model.shape}
            data-status={model.status?.activeStatus}
            data-self={model.isSelf || undefined}
            data-themed={themed || undefined}
            data-tone={themed ? (tone ?? undefined) : undefined}
            data-has-banner={model.banner ? "" : undefined}
            data-has-background={model.background ? "" : undefined}
            data-loaded={model.loaded || undefined}>
            {surface === "panel" && animatedBackground && model.background && (
              <div className="profile-background-media" aria-hidden>
                <ProfileMedia media={model.background} playing={playMedia} className="profile-banner-video" />
              </div>
            )}
            {layout.map((region) => {
              const Region = region.id === "header" ? "header" : "div";
              return (
                <Region key={region.id} className={`profile-${region.id}`}>
                  {region.sections.map((section) => (
                    <ProfileSection key={section} id={section} />
                  ))}
                </Region>
              );
            })}
            {controls?.bottom && <div className="profile-controls-spacer" aria-hidden />}
          </div>
        </div>
        {controls?.topEnd && (
          <div className="profile-controls" data-placement="top-end">
            {controls.topEnd}
          </div>
        )}
        {controls?.bottom && (
          <div ref={controlsRef} className="profile-controls" data-placement="bottom">
            {controls.bottom}
          </div>
        )}
      </div>
    </ProfileViewContext.Provider>
  );
}
