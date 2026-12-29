# Profiles and badges

People can customise their whole profile: a display name, tagline and about me; a profile picture in one of four shapes; a banner; a full-height background for the panel beside direct messages; two theme colours; and their own CSS, animations included. Badges made by server managers and instance admins show on profiles too, as do the servers and friends a viewer has in common with the owner.

## Where profiles appear

| Surface | Component                                  | Opened from                                           |
| ------- | ------------------------------------------ | ----------------------------------------------------- |
| `card`  | `UserProfileCard`, in `UserMenu`'s popover | Left-clicking anyone, anywhere                        |
| `panel` | `UserProfileSidebar`                       | The person icon in a one-to-one direct message        |
| `full`  | `UserProfileDialog`                        | "View full profile", or "View Profile" in a user menu |

All three render `ProfileView` (`frontend/src/components/profile/`):

- **`layouts.ts`** says which sections each surface shows, in which region and order, and the full profile's tabs.
- **`sections.tsx`** holds one small component per section. Each reads the profile from context and renders one block with stable class names.
- **`model.ts`** assembles what the sections draw from the live user record, the fetched profile, the server it was opened from, and any unsaved draft.
- **`frontend/src/styles/profile.css`** holds every visual decision, behind custom properties with per-surface overrides on `.profile[data-surface="…"]`. It sits in the `components` cascade layer, so Tailwind utilities and people's own CSS both override it. The picture-shape classes are unlayered, because the avatar components carry Tailwind's `rounded-full`.

The class names and custom properties under [Custom CSS](#custom-css) are a public contract: people write CSS against them. Restyle them freely, but renaming or removing one breaks the profiles that use it.

Settings → Accessibility controls how other people's profiles play: **Animate other people's profiles** (GIF, WebP and WebM pictures, in opened profiles and DM panels, or while they speak), **Always animate their pictures** (everywhere, all the time), **Show custom profile CSS** and **Play profile animations** (CSS animations). Reduced motion and hidden tabs stop playback.

## What people can set

Settings → Profile edits everything, with a live preview of each surface, and saves only the fields changed on the page. Lengths are limited in the SDK (`MAX_DISPLAY_NAME_LENGTH` 32, `MAX_PRONOUNS_LENGTH` 40 for the tagline, `MAX_BIO_LENGTH` 400). The server refuses control characters and text-direction overrides, so one name cannot be drawn to read as another, and treats text with nothing visible as empty.

- **Display name** replaces the username wherever a name is shown (a server nickname still wins inside its server). The username stays the unique handle, shown on every profile and on the controls profile CSS cannot reach ("Message @username").
- **Picture shape:** circle (the default), square, squircle or hexagon, wherever the picture is drawn, initials included. Squircle and hexagon are SVG masks in `profile.css`; `sdk/src/avatarShapes.ts` holds the same paths, and a unit test keeps the two identical.
- **Theme colours** paint the profile from the primary to the accent colour, with text switched light or dark by their luminance.
- **Private notes** about other people are per-person settings (`UserPeerSettings.note`), shown only to their author, below the full profile.
- **Who can find me in search:** everyone, people who share a server (the default) or nobody (`Users.searchVisibility`). It applies to every search by username, address or GUID, from this instance or another, and to friend requests. Existing servers, conversations and friendships are unaffected.
- **Who can message me:** see [People](people.md#friends-and-blocking).

Profiles are fetched by GUID (`GET /user/:userGuid/profile`); no route takes a person's local id, so profiles can't be read by counting through ids.

Across instances, only accepted friends receive each other's availability, mobile indicator and custom status (a message, and a standard or custom emoji).

## Pictures

Profile pictures, banners, panel backgrounds, badge pictures, and a server's icon and banner all go through `ProfileImageService` (`backend/src/services/profileImage.ts`):

- **Checked by content.** The bytes must decode as PNG, JPEG, GIF, WebP or AVIF, whatever the name or type claims, within 8192×8192 and 64 megapixels.
- **Framed and turned when chosen.** `ImageCropDialog` frames the picture in the right shape and aspect (1:1 pictures and badges, 3:1 banners, 1:3 backgrounds), and can rotate it. The original is uploaded with `crop=x,y,width,height[,rotation]` and the server cuts it (`backend/src/services/turnedCrop.ts`; `sdk/src/imageRotation.ts` is shared by both sides). Animations are cropped frame by frame and keep moving. Space a turned picture leaves uncovered is stored as transparency. Turning an animation of more than 1,000 frames is refused.
- **Scaled and cleaned.** Every picture is re-encoded, which applies its EXIF orientation and drops the rest of the metadata, including location. It is scaled to fit its kind: pictures and server icons 1024², banners 2400×800, backgrounds 1200×3000, badges 256². A GIF stays a GIF; other animations are stored as WebP.
- **Limited by the instance:** Manage instance → Config → Profiles sets the size limit for each kind (8, 10 and 10 MB by default), whether animated pictures are allowed, and custom CSS (on or off, and up to 16 KB by default, 64 KB at most). The general file limit applies as well, whichever is smaller. Badge pictures have a fixed 1 MB cap and may always be animated.
- **Video pictures**, with `profiles.videoImages` on (off by default): WebM avatars and banners are re-encoded by ffmpeg, cropped, cut to `profiles.videoMaxSeconds`, silenced and stripped of metadata, with a still poster for notifications and reduced motion (`backend/src/services/profileVideo.ts`). Without ffmpeg the instance reports video as unavailable.

## Custom CSS

`compileProfileCss` (`sdk/src/profileCss.ts`) checks and scopes a profile's CSS in two places: the server refuses to save CSS that fails it, reporting the line and column, and every viewer compiles stored CSS through it again before applying it.

What the compiler guarantees:

- **Rules only match inside that profile.** Every selector is prefixed with `[data-profile-scope="u<id>"]` and a descendant combinator. Selectors that could reach outside anyway are refused: leading `+`/`~`, nesting (`&`), `:root`, `:host`, `:scope`, `::part()`, `::slotted()`, `::backdrop` and view transitions.
- **Nothing loads from anywhere:** no `url()`, `image-set()`, `image()`, `element()`, `@import` or `@font-face`, escaped spellings included. Values may only call functions on an allowlist (colours, maths, gradients, transforms, filters, shapes, easing). Pictures come from the profile's own uploads, through the variables below.
- **Names stay in the scope.** `@keyframes` are renamed (`pf-u<id>-<name>`) with their references. Only `@media`, `@supports`, `@container`, `@keyframes` and `@starting-style` are accepted; `@property`, `@counter-style`, `@layer`, `anchor-name`, `view-transition-name` and `-webkit-app-region` are refused.
- **CSS cannot write words.** Strings may hold emoji and symbols but no letters or digits (font and grid-area names excepted), and counters are unavailable, so `content` cannot put someone else's name where the profile's own handle belongs.
- **The output is rebuilt from tokens,** so the browser parses exactly what was checked. Brackets nest at most 32 deep, and a stylesheet has at most 1,000 rules.

What the client adds:

- The scope element uses `contain: layout paint style`, `isolation: isolate` and clipping, so nothing a profile draws leaves its box, `position: fixed` included.
- The `<style>` element sits beside the scope, not inside it, so profile CSS cannot reveal its own text.
- The controls to message, friend or block someone, the note about them and the badge tooltips sit outside the scope and above it.
- An instance can turn custom CSS off, which hides existing CSS without deleting it; CSS over a lowered limit stops showing until its owner shortens it. Instance admins and moderators can reset someone's customisation from Manage instance → Users (moderators cannot reset an admin).

Stable hooks for profile CSS, also listed in the editor under "What you can style":

| Selector                                                           | What it is                                                                                                |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- |
| `.profile`                                                         | The whole profile: `[data-surface]` card, panel or full; `[data-shape]`, `[data-status]`, `[data-themed]` |
| `.profile-header`                                                  | Banner, picture and status bubble, as a grid                                                              |
| `.profile-banner`                                                  | The banner, its picture as the background                                                                 |
| `.profile-avatar`, `.profile-avatar-ring`, `.profile-avatar-image` | The picture, its ring, the image                                                                          |
| `.profile-status-dot`, `.profile-status-bubble`                    | Presence (`[data-status]`) and the custom status                                                          |
| `.profile-body`                                                    | Everything below the header                                                                               |
| `.profile-display-name`, `.profile-handle`                         | The name, and the username with tagline                                                                   |
| `.profile-badges`, `.profile-badge`                                | The badges                                                                                                |
| `.profile-section`, `.profile-section-title`                       | Each titled block                                                                                         |
| `.profile-bio-text`, `.profile-member-since`, `.profile-roles`     | About me, join dates, roles in the server opened from                                                     |
| `.profile-mutual-summary`, `.profile-mutual-link`                  | The card's links to what you have in common                                                               |
| `.profile-mutual-servers`, `.profile-mutual-friends`               | The lists of them                                                                                         |
| `.profile-tabs`, `.profile-tab`                                    | The full profile's tabs                                                                                   |

Custom properties set on every profile: `--profile-avatar-image`, `--profile-banner-image`, `--profile-background-image` (each a `url(…)`), `--profile-primary`, `--profile-accent`; and the layout ones from `profile.css`, such as `--profile-text`, `--profile-banner-height`, `--profile-avatar-size` and `--profile-padding`.

## Badges

- **Instance badges** (`serverId` 0) are made and given out by instance admins (Manage instance → Badges), and show on profiles everywhere.
- **Server badges** are made and given out by members with `manage_badges` in Server Settings → Badges. They can only be given to members, and show only to people who share the server with the holder; a holder who leaves keeps the badge, hidden until they rejoin. Changes are recorded in the audit log.
- A badge has a name, description, colour, and a picture or an emoji. Giving one can include a reason, shown on the profile. Each scope holds at most 250 badges.
- Holders can hide any badge from their profile (Settings → Profile → Your badges).
- A newly given badge pops up for its holder like a game achievement, with a chime (`frontend/public/audio/achievement.wav`). `BadgeAwardBridge` shows it from the live `badge:awarded` event, or at startup for badges given while the holder was away (`UserBadges.seenAt`).

### Auto-assigned badges

An instance badge can be given out by a rule: its **Auto** switch in Manage instance → Badges opens the condition builder. A rule is a set of **criteria groups** (any may hold, OR), each a list of conditions (all must hold, AND), at most 5 groups of 10 conditions. The catalogue, validation, evaluation and wording are in `sdk/src/badgeRules.ts`, so the builder offers exactly what the server accepts.

| Field                                  | Operators                                                                         |
| -------------------------------------- | --------------------------------------------------------------------------------- |
| An action (`action.<name>`, below)     | for the first time; at least N times                                              |
| Account (`account.created`)            | is at least N years old; at least N days old; created before / on or after a date |
| Picture shape (`profile.avatar_shape`) | is / is not a shape                                                               |
| A profile part (`profile.<part>`)      | is filled in; is empty                                                            |

Actions (`BADGE_ACTIONS`) are stored by name, so the list is append-only: message, attachment, gif, reaction, buzz, urgent message, poll create, poll vote, message pin, voice join, screen share, webcam, server create, server join, friend add.

Rules are checked (`backend/src/services/autoBadge.ts`) after an action a switched-on rule counts (in `UserActionCounts`; actions no rule asks about aren't counted), on saving a profile, on connecting, for everyone when a rule is switched on or changed, and hourly for account-age rules. Checks run in the background and never fail the request that caused them. Accounts awaiting approval or refused earn nothing. Rules only give badges, never take them away. Enabled rules are cached for 30 seconds.

## Data

| Table / column                                   | Holds                                                                                            |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------ |
| `Users.displayName`, `avatarShape`, `background` | Shown wherever the user is, so kept with the username and pictures                               |
| `UserProfiles` (one row per user with any set)   | Tagline, bio, colours and custom CSS; kept off `Users` because member lists load whole user rows |
| `Badges`                                         | Badge definitions; `serverId` 0 for instance badges, with names unique per scope                 |
| `Badges.autoAssign`, `autoRule`                  | Whether an instance badge is given by its rule, and the rule (`IBadgeRule`)                      |
| `UserBadges`                                     | Holders, with the reason, who gave it, whether it is hidden, `auto`, and `seenAt` for the popup  |
| `UserActionCounts`                               | How often each person did each action a rule counts                                              |

Queries that list user columns share `backend/src/lib/userAttributes.ts`, so a new public user field is added once. Public profile changes are sent as `user:profile:updated`; that, `user:badges:changed` and `badge:updated` mark cached profiles stale in `profileStore`.

Tests: `sdk/tests/profileCss.test.ts` (the compiler and badge rules), `backend/tests/api/profiles.test.ts` and `badges.test.ts`, and `frontend/tests/regression/profile-customisation.spec.ts`, `profile-settings.spec.ts` and `crop.spec.ts`.
