# Fusion

Fusion is the web app's interface, and the only one (`components/shell/ModernShell.tsx`, mounted by `ChatArea`). How its glass and motion are kept cheap is in [Glass, blur & motion](effects.md). Files named here are in `frontend/src/` unless the path says otherwise.

## Layout

- A top command bar, a floating navigation dock, a server directory as Home, Activity and Inbox pages, Friends, and a voice orbit. **Ctrl/Cmd + K** opens the command launcher.
- **Home** lists servers, filtered by All, Active (someone in a call) or Unread, busiest first, with favourites leading.
- **Conversations** beside a direct message are ordered by their latest message, with friends not yet written to beneath them (`components/shell/conversations.ts`).
- **The app reopens where you were**: the server and channel last open on this device, kept in local storage (`lib/lastPlace.ts`). It never reopens a voice channel, since that would join its call.
- **The navigation dock** can be moved and locked; its place is kept in the browser.

## Split view

A second conversation opens beside the first. You can drag a conversation, a friend, a member or a message author into the open one, or use the split button, the launcher, or a channel's **Open beside this conversation**. Each pane keeps its own draft. The second pane (`components/shell/SplitConversation.tsx`) reads the same message store as the main view.

## Calls while you move around

- A call stays connected across pages, with its controls at the bottom left.
- A watched stream carries on in a small player when you leave its room, docked above the call bar or dragged free. Your own share gets a muted preview that follows you, with **Back to the stream** and **Hide preview**.
- Dropping the call panel, or a stream's or activity's small window, on a text conversation opens the call with that conversation beside it (`lib/callDrop.ts`).
- **Hide bottom bar** hides the stage's row of participants.

## Settings

Settings has Account, Profile, Appearance, Notifications, Audio and Video, Typing & Input and Accessibility, plus Desktop App in the desktop app. What a setting does is behind an info icon beside its name (`components/ui/info-hint.tsx`). Global volumes (microphone, playback, soundboard, notifications) stop at 100%; one person's or one stream's volume can reach 400%.

## Colour themes

Settings → Appearance → Theme offers ready-made themes: Fusion's own, plus Oasis, Midnight, Daylight, Coral, Camel and Seaweed (the `colorTheme` preference, `sdk/src/colorThemes.ts`).

- Picking those six in order reveals two hidden ones, Rainbow and Purple Haze.
- PURE GOLD is offered to accounts that unlocked Turbo Pro Max, a joke unlock with no payment (`POST /api/v1/user/turbo`).

Themes are stylesheets in the `palette` cascade layer, after Fusion's own (`lib/colorThemes.ts`).

## Your own colours

**Settings → Appearance → Your colours** takes CSS that restyles the colours for that account only. It's saved to the account (`colorCss`, up to 32,768 characters), so it follows the person to every device, and nobody else sees it.

- **It overrides the palette.** The palette is in `styles/theme.css` and `styles/fusion-glass.css`, inside the `palette` cascade layer. The person's CSS is applied after every other stylesheet and outside any layer, so `:root { --primary: hotpink; }` wins whatever its selectors. It also applies over a colour theme.
- **Only colour declarations are kept** (`lib/colorCss.ts`): custom properties and colour properties such as `color`, `background-color`, borders, `fill`, `stroke` and shadows. Everything else is dropped and named in the editor, so a mistake can't hide the controls needed to undo it.
- **Light or dark** follows the background's brightness (`data-theme`).
- **Forced colours** from the system always win.
