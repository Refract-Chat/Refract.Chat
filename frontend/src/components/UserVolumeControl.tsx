import { ClientKind, MAX_VOLUME_PERCENT, type IClientKind } from "@refract-chat/sdk";
import { useEffect, useRef, useState } from "react";
import { Monitor, Smartphone, Volume2 } from "lucide-react";
import { usePeerSettings } from "../hooks/usePeerSettings";

const PROFILES: { client: IClientKind; label: string; Icon: typeof Monitor }[] = [
  { client: ClientKind.DESKTOP, label: "Desktop", Icon: Monitor },
  { client: ClientKind.MOBILE, label: "Mobile", Icon: Smartphone },
];

/**
 * Inline menu control; closing the menu flushes the last drag value.
 *
 * Someone has a volume for the desktop app (or a browser) and one for the
 * mobile app, since a phone's microphone is far louder: the one shown is for
 * the app they are in the call from (`client`), and the other can be picked.
 */
export function UserVolumeControl({ userId, client = ClientKind.DESKTOP }: { userId: number; client?: IClientKind }) {
  const { getPeerVolume, setPeerVolume } = usePeerSettings();
  const [profile, setProfile] = useState(client);
  const stored = getPeerVolume(userId, profile);
  const [volume, setVolume] = useState(stored);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // the value still to save, and which of their volumes it is for
  const pending = useRef<{ value: number; profile: IClientKind } | null>(null);
  const save = useRef(setPeerVolume);
  save.current = setPeerVolume;

  const flush = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    if (pending.current === null) return;
    const next = pending.current;
    pending.current = null;
    void save.current(userId, next.value === 100 ? null : next.value, next.profile);
  };
  useEffect(() => () => flush(), [userId]);
  useEffect(() => {
    if (pending.current === null) setVolume(stored);
  }, [stored]);

  const change = (next: number) => {
    setVolume(next);
    pending.current = { value: next, profile };
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(flush, 150);
  };

  const showProfile = (next: IClientKind) => {
    if (next === profile) return;
    flush();
    const nextStored = getPeerVolume(userId, next);
    setProfile(next);
    setVolume(nextStored);
  };

  return (
    <div
      className="space-y-2 px-2 py-2"
      role="group"
      aria-label="User volume"
      onKeyDown={(event) => {
        // Keep slider arrows and Home/End out of the menu's roving focus.
        if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", " "].includes(event.key))
          event.stopPropagation();
      }}>
      <div className="flex items-center gap-2 text-sm">
        <Volume2 size={16} />
        <span>Volume</span>
        <output className="ml-auto">{volume}%</output>
      </div>
      <div className="flex gap-1 rounded-md bg-foreground/5 p-0.5 text-xs" role="group" aria-label="Volume for">
        {PROFILES.map(({ client: kind, label, Icon }) => (
          <button
            key={kind}
            type="button"
            aria-pressed={profile === kind}
            onClick={() => showProfile(kind)}
            className={`flex flex-1 items-center justify-center gap-1 rounded px-1.5 py-0.5 ${
              profile === kind ? "bg-card text-foreground shadow-sm" : "text-foreground/60 hover:text-foreground"
            }`}>
            <Icon size={12} aria-hidden />
            {label}
            {kind === client && (
              <span className="h-1.5 w-1.5 rounded-full bg-primary" title="In the call from this">
                <span className="sr-only"> (in the call from this)</span>
              </span>
            )}
          </button>
        ))}
      </div>
      <input
        type="range"
        aria-label="User volume"
        min={0}
        max={MAX_VOLUME_PERCENT}
        step={5}
        value={volume}
        onChange={(event) => change(Number(event.target.value))}
        onPointerUp={flush}
        className="w-full cursor-pointer accent-[var(--primary)]"
      />
      <div className="flex justify-end text-xs">
        <button
          type="button"
          onClick={() => {
            change(100);
            flush();
          }}
          className="text-foreground/60 hover:text-foreground">
          Reset
        </button>
      </div>
    </div>
  );
}
