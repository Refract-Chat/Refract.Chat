/**
 * What people can write profile CSS against: the class names and custom
 * properties profile.css and the sections use. Shown in the CSS editor and in
 * website/src/docs/internals/features/profiles-and-badges.md.
 *
 * These are a promise. A redesign can restyle every one of them, but
 * renaming or removing one breaks the profiles written against it.
 */
export const PROFILE_CSS_SELECTORS: [selector: string, description: string][] = [
  [
    ".profile",
    'The whole profile. [data-surface] is "card", "panel", "full" or "call"; also [data-shape], [data-status], [data-themed]',
  ],
  [".profile-header", "Banner, picture and status bubble, laid out as a grid"],
  [".profile-banner", "The banner; its picture is the background"],
  [".profile-avatar", "Your picture, with its ring"],
  [".profile-avatar-ring", "The ring behind your picture"],
  [".profile-avatar-image", "The picture itself"],
  [".profile-status-dot", "Online, idle, do not disturb or offline, as [data-status]"],
  [".profile-status-bubble", "Your custom status, beside the picture"],
  [".profile-body", "Everything below the header"],
  [".profile-display-name", "Your display name"],
  [".profile-handle", "Your username and tagline"],
  [".profile-badges", "The row of badges; each is a .profile-badge"],
  [".profile-section", "Each titled block, with a .profile-section-title"],
  [".profile-bio-text", "Your about me"],
  [".profile-member-since", "When you joined"],
  [".profile-roles", "Your roles, when opened from a server"],
  [".profile-mutual-summary", "The card's links to servers and friends in common; each is a .profile-mutual-link"],
  [".profile-mutual-servers", "Servers in common (panel and full profile)"],
  [".profile-mutual-friends", "Friends in common (panel and full profile)"],
  [".profile-tabs", "The full profile's tabs; each is a .profile-tab"],
];

export const PROFILE_CSS_VARIABLES: [name: string, description: string][] = [
  ["--profile-avatar-image", "Your picture, as url(…)"],
  ["--profile-banner-image", "Your banner, as url(…)"],
  ["--profile-background-image", "Your full-height background, as url(…)"],
  ["--profile-primary", "Your primary colour"],
  ["--profile-accent", "Your accent colour"],
  ["--profile-text", "The text colour"],
  ["--profile-banner-height", "Banner height"],
  ["--profile-avatar-size", "Picture size"],
  ["--profile-padding", "Space around the edges"],
];

export const PROFILE_CSS_EXAMPLE = `/* a slow glow around your picture, following its shape */
.profile-avatar {
  animation: glow 3s ease-in-out infinite;
}

@keyframes glow {
  50% {
    filter: drop-shadow(0 0 12px var(--profile-accent, #a78bfa));
  }
}

/* only on the full-height panel: a taller banner */
.profile[data-surface="panel"] .profile-banner {
  --profile-banner-height: 160px;
}
`;
