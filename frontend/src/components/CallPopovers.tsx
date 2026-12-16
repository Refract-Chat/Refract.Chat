import { lazy, Suspense, type ComponentProps } from "react";

/**
 * The call bar's popovers, loaded when the call bar first draws them: each
 * brings livekit with it (the soundboard's player, the share's codec checks),
 * and the call bar is part of the shell everyone loads. Until a popover has
 * loaded, its button shows on its own.
 */

const LoadedSoundboardPopover = lazy(() =>
  import("./soundboard/SoundboardPopover").then((module) => ({ default: module.SoundboardPopover })),
);
const LoadedScreenShareSettingsPopover = lazy(() =>
  import("./ScreenShareSettingsPopover").then((module) => ({ default: module.ScreenShareSettingsPopover })),
);

type SoundboardPopoverProps = ComponentProps<typeof import("./soundboard/SoundboardPopover").SoundboardPopover>;
type ScreenShareSettingsPopoverProps = ComponentProps<
  typeof import("./ScreenShareSettingsPopover").ScreenShareSettingsPopover
>;

export function SoundboardPopover(props: SoundboardPopoverProps) {
  return (
    <Suspense fallback={props.trigger}>
      <LoadedSoundboardPopover {...props} />
    </Suspense>
  );
}

export function ScreenShareSettingsPopover(props: ScreenShareSettingsPopoverProps) {
  return (
    <Suspense fallback={props.trigger}>
      <LoadedScreenShareSettingsPopover {...props} />
    </Suspense>
  );
}
