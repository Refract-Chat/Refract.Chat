# Frontend effects: glass, blur and motion

Fusion's look is translucent glass over a still aurora, with a few decorative loops (the call orbit, the speaking bars, the beam companion). Each backdrop blur is a layer the GPU redraws whenever what is behind it moves, and each loop runs every frame, so both are kept few, small, and switchable from one place.

## Where blur is allowed

Blur only where something moves behind the surface:

- the header (`.shell-header::before`), over the message list;
- the dock and the call bar;
- what floats: dialogs, menus, popovers, toasts, the composer's suggestion lists, and sticky bars over scrolling settings.

Not on:

- **panels that sit on the canvas** (the channel and conversation sidebars, the server cards). Only the still aurora is behind them, which a translucent fill shows the same as a blur would;
- **anything repeated per item** (call tiles, message hover toolbars, emoji picker labels). One layer per item adds up quickly;
- **anything over video** (stream controls, name labels, stats). The blur would be recomputed every frame;
- **scrims.** A dialog's overlay is a plain dim; a blurred scrim under a blurred dialog is the costliest pair there is.

## The tokens and utilities

The strength of every blur is set in one place, `styles/fusion-glass.css`:

| Token                | Value        | Used for                              |
| -------------------- | ------------ | ------------------------------------- |
| `--fusion-blur`      | `blur(12px)` | Panels, dialogs, bars over content    |
| `--fusion-menu-blur` | `blur(16px)` | Menus and toasts, which have no scrim |

Neither uses `saturate()`, which is a filter pass of its own. The shell and every Radix surface (`[data-slot=…-content]`) get their blur from the rules in that file. Anything else uses one of two classes instead of Tailwind's `backdrop-blur-*`:

- `glass-surface`: a bar or card over moving content;
- `glass-menu`: something floating with no scrim behind it.

Don't add `backdrop-blur-*` classes or literal `blur(…)` values in components; they would ignore the tokens and the switches below.

## The switches

`contexts/ThemeContext.tsx` sets these on `<html>`, so portalled menus, dialogs, toasts and the sign-in pages follow them as the shell does:

| Attribute           | From                                                                       | Effect                                                             |
| ------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `data-transparency` | `reduceTransparency`, or the system's reduced transparency                 | Solid panels, no blur (`fusion-glass.css`)                         |
| `data-effects`      | `reduceEffects` (Settings → Accessibility), or the system's reduced motion | `reduced`: no blur, glass kept; decorative loops stop              |
| `data-animations`   | `enableAnimation`                                                          | `false`: no animation or transition anywhere (`styles/motion.css`) |
| `data-hidden`       | The page being hidden                                                      | Every CSS animation pauses (`styles/motion.css`)                   |

`reduceEffects` is never guessed from the hardware: the app looks the same on every machine, and tests don't depend on the one they run on.

## Motion

- **CSS loops** follow the root attributes. Global gates are in `styles/motion.css`; a decorative loop (the orbit, speaking bars, the call wave) also stops under `:root[data-effects="reduced"]`. Functional motion, such as spinners and the calling pulse, stays.
- **JS loops** ask `useMotion()` from `contexts/ThemeContext.tsx`: `still` when animation is off, effects are reduced or the system asks for reduced motion; `hidden` while the page is hidden. `VoiceOrbit`, the beam companion and the sign-in backdrop use it. A loop that runs on `requestAnimationFrame` also stops itself when nothing is changing, as the orbit does.
- Regression fixtures that mock `ThemeContext` export `useMotion` too.

## Checking a change

Profile the shell under 4× CPU throttling in DevTools (Performance, with "Paint flashing" and "Layer borders" in Rendering) before and after: a new blur shows as a new layer, and a loop as continuous paint while nothing should move. Toggle Reduce effects and check nothing is still blurred or looping.
