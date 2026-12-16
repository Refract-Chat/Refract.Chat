import { Gamepad2, HeadphoneOff, KeyboardOff, MicOff, Monitor, Music2, Smartphone, Video, Volume2 } from "lucide-react";

import type { CallPerson } from "../hooks/useCallPeople";

interface VoiceStatusIconsProps {
  person: Pick<CallPerson, "muted" | "deafened" | "speaking" | "soundboard" | "camera" | "screen" | "afk" | "mobile">;
  /** in the call's activity */
  inActivity?: boolean;
  size?: number;
}

/**
 * AFK sits before the name rather than with the status icons: it is why the
 * person is faded, so it reads first. Each list places it itself.
 */
export function VoiceAfkIcon({ size = 12, className }: { size?: number; className?: string }) {
  return <KeyboardOff size={size} data-voice-status="afk" aria-label="AFK" className={className} />;
}

/**
 * How someone is in a call, as icons: the same everywhere they are listed -
 * the channel list, the stage's people - so speaking always looks like speaking.
 * Muted and deafened are separate states, so both show side by side; a deafened
 * bot can still be playing, so speaking doesn't depend on deafened. A phone
 * marks someone in it from the mobile app, who has a volume of their own there.
 */
export function VoiceStatusIcons({ person, inActivity = false, size = 12 }: VoiceStatusIconsProps) {
  return (
    <>
      {person.muted && <MicOff size={size} data-voice-status="muted" />}
      {person.deafened && <HeadphoneOff size={size} data-voice-status="deafened" />}
      {!person.muted && person.speaking && (
        <Volume2 size={size} className="text-primary" data-voice-status="speaking" />
      )}
      {person.soundboard && (
        <Music2 size={size} className="text-primary" data-voice-status="soundboard" aria-label="Playing soundboard" />
      )}
      {person.camera && <Video size={size} />}
      {person.screen && <Monitor size={size} />}
      {inActivity && <Gamepad2 size={size} data-voice-status="activity" />}
      {person.mobile && <Smartphone size={size} data-voice-status="mobile" />}
    </>
  );
}
