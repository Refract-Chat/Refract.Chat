import { useRef, useState, type ReactElement, type RefObject } from "react";
import {
  ArrowDownAZ,
  ChevronDown,
  ChevronRight,
  Clock,
  DoorOpen,
  Loader2,
  Search,
  Square,
  Volume1,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { groupSoundboardSounds, toApiErrorResponse, type ISoundboardSound } from "@refract-chat/sdk";

import { usePreferences } from "../../contexts/PreferencesContext";
import { useEntranceSound } from "../../hooks/useEntranceSound";
import { useServerSoundboard } from "../../hooks/useServerSoundboard";
import { useSoundboardPlayer } from "../../hooks/useSoundboardPlayer";
import { soundboardPlayer } from "../../lib/soundboardPlayer";
import { soundboardVolumePercent } from "../../lib/soundVolume";
import {
  DEFAULT_VOLUME_PERCENT,
  MAX_SOUND_VOLUME_PERCENT,
  MIN_VOLUME_PERCENT,
  VOLUME_STEP_PERCENT,
} from "@refract-chat/sdk";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { cn } from "../ui/utils";
import { SoundEmoji } from "./SoundEmoji";

/**
 * The sounds of the server the call is in, to play into it. Sounds go out on
 * their own track, so they play while muted too.
 */
export function SoundboardPopover({
  serverId,
  trigger,
  align = "end",
}: {
  serverId: number;
  trigger: ReactElement;
  align?: "start" | "center" | "end";
}) {
  const [open, setOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          searchRef.current?.focus();
        }}
        className="w-80 overflow-hidden border-foreground/20 bg-popover/95 p-0 text-foreground">
        {open && <SoundboardGrid key={serverId} serverId={serverId} searchRef={searchRef} />}
      </PopoverContent>
    </Popover>
  );
}

function SoundboardGrid({ serverId, searchRef }: { serverId: number; searchRef: RefObject<HTMLInputElement | null> }) {
  const { sounds, categories, uncategorizedPosition, error, reload } = useServerSoundboard(serverId);
  const { available, playingSoundId } = useSoundboardPlayer();
  const { preferences, updatePreferences } = usePreferences();
  const sort = preferences.soundboardSort ?? "name";
  const [loadingId, setLoadingId] = useState<number | null>(null);
  const [entranceId, setEntranceId] = useEntranceSound(serverId);
  const entrance = sounds?.find((sound) => sound.id === entranceId);
  const [query, setQuery] = useState("");
  const [collapsed, setCollapsed] = useState<Set<number | null>>(() => new Set());
  const groups = groupSoundboardSounds(sounds ?? [], categories, { query, uncategorizedPosition, sort });
  const searching = query.trim().length > 0;

  const play = async (sound: ISoundboardSound) => {
    setLoadingId(sound.id);
    try {
      await soundboardPlayer.play(sound);
    } catch (playError) {
      toast.error(toApiErrorResponse(playError).message || "That sound could not be played.");
    } finally {
      setLoadingId((current) => (current === sound.id ? null : current));
    }
  };

  return (
    <div className="flex flex-col">
      {/* laid out as the GIF picker's search, so the two popups read alike */}
      <div className="flex items-center gap-2 border-b border-foreground/10 px-3 py-2">
        <Search size={14} className="shrink-0 text-foreground/40" />
        <input
          ref={searchRef}
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label="Search soundboard"
          placeholder="Search soundboard"
          maxLength={100}
          className="min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-foreground/40 focus:outline-none"
        />
        {query && (
          <button
            type="button"
            aria-label="Clear sound search"
            onClick={() => {
              setQuery("");
              searchRef.current?.focus();
            }}
            className="rounded p-0.5 text-foreground/60 hover:bg-foreground/10">
            <X size={14} />
          </button>
        )}
        <button
          type="button"
          aria-label={sort === "name" ? "Sorted A to Z; sort newest first" : "Sorted newest first; sort A to Z"}
          title={sort === "name" ? "Sorted A–Z" : "Sorted newest first"}
          onClick={() => updatePreferences({ soundboardSort: sort === "name" ? "newest" : "name" })}
          className="shrink-0 rounded p-0.5 text-foreground/60 hover:bg-foreground/10 hover:text-foreground">
          {sort === "name" ? <ArrowDownAZ size={14} /> : <Clock size={14} />}
        </button>
        {playingSoundId !== null && (
          <button
            type="button"
            onClick={() => soundboardPlayer.stop()}
            className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-xs text-foreground/70 hover:bg-foreground/10 hover:text-foreground">
            <Square size={12} /> Stop
          </button>
        )}
      </div>

      <div className="space-y-3 p-3">
        {error && <p className="text-xs text-red-400">{error}</p>}
        {error && (
          <button type="button" onClick={reload} className="text-xs text-foreground/80 underline">
            Retry loading sounds
          </button>
        )}
        {!sounds && !error && <p className="text-xs text-foreground/50">Loading sounds…</p>}
        {sounds?.length === 0 && <p className="text-xs text-foreground/50">This server has no sounds yet.</p>}
        {sounds && sounds.length > 0 && groups.length === 0 && (
          <p className="text-xs text-foreground/50" role="status">
            No sounds match your search.
          </p>
        )}

        {sounds && sounds.length > 0 && (
          <div className="max-h-72 space-y-3 overflow-y-auto pr-1">
            {groups.map((group) => {
              const expanded = searching || !collapsed.has(group.id);
              const groupId = `soundboard-${serverId}-${group.id ?? "uncategorized"}`;
              return (
                <section key={group.id ?? "uncategorized"}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    aria-controls={groupId}
                    disabled={searching}
                    onClick={() =>
                      setCollapsed((previous) => {
                        const next = new Set(previous);
                        if (next.has(group.id)) next.delete(group.id);
                        else next.add(group.id);
                        return next;
                      })
                    }
                    className="mb-1.5 flex w-full items-center gap-1.5 rounded-md py-1 text-left text-xs font-semibold text-foreground/65 hover:text-foreground disabled:cursor-default">
                    {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    <span className="min-w-0 flex-1 truncate">{group.name}</span>
                    <span className="text-[11px] font-normal text-foreground/40">{group.sounds.length}</span>
                  </button>
                  {expanded && (
                    <div id={groupId} className="grid grid-cols-3 gap-2">
                      {group.sounds.map((sound) => {
                        const isEntrance = entranceId === sound.id;
                        const isPlaying = playingSoundId === sound.id;
                        return (
                          <div key={sound.id} className="group relative min-w-0">
                            {/* the sound that is playing is its own stop button, where the eye already is */}
                            <button
                              type="button"
                              disabled={!available}
                              onClick={() => (isPlaying ? soundboardPlayer.stop() : void play(sound))}
                              aria-label={isPlaying ? `Stop ${sound.name}` : `Play ${sound.name}`}
                              title={isPlaying ? `Stop ${sound.name}` : sound.name}
                              className={cn(
                                "flex w-full min-w-0 flex-col items-center gap-1 rounded-lg border border-foreground/10 bg-foreground/5 px-2 py-2 text-xs text-foreground/85 transition-colors hover:bg-foreground/15 disabled:opacity-50",
                                isPlaying && "border-primary/60 bg-primary/15",
                              )}>
                              <span className="grid h-6 place-items-center text-lg leading-none">
                                {loadingId === sound.id ? (
                                  <Loader2 size={16} className="animate-spin" />
                                ) : isPlaying ? (
                                  <Square size={16} className="fill-current text-primary" />
                                ) : (
                                  <SoundEmoji emoji={sound.emoji} />
                                )}
                              </span>
                              <span className="w-full truncate text-center">{sound.name}</span>
                            </button>
                            {/* beside the play button rather than in it; it works outside a call too */}
                            <button
                              type="button"
                              aria-pressed={isEntrance}
                              aria-label={
                                isEntrance
                                  ? `Stop using ${sound.name} as your entrance sound`
                                  : `Use ${sound.name} as your entrance sound`
                              }
                              title={
                                isEntrance
                                  ? "Your entrance sound here - click to stop using it"
                                  : "Play this when you join a voice channel here"
                              }
                              onClick={() => setEntranceId(isEntrance ? null : sound.id)}
                              className={cn(
                                "absolute right-1 top-1 grid h-5 w-5 place-items-center rounded-md text-foreground/60 opacity-0 transition-opacity hover:bg-foreground/15 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100",
                                isEntrance && "bg-primary/20 text-primary opacity-100",
                              )}>
                              <DoorOpen size={12} />
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </section>
              );
            })}
          </div>
        )}

        {sounds && sounds.length > 0 && (
          <p className="flex items-center gap-1.5 text-[11px] text-foreground/60">
            <DoorOpen size={12} className="shrink-0" />
            {entrance ? (
              <span className="min-w-0 truncate">
                Entrance sound: <span className="text-foreground/85">{entrance.name}</span>, plays when you join a voice
                channel here
              </span>
            ) : (
              "Pick a sound's door to play it for everyone when you join a voice channel here."
            )}
          </p>
        )}
      </div>

      <SoundboardVolume />
    </div>
  );
}

/** the same global soundboard level as in settings, to hand while clips are playing */
function SoundboardVolume() {
  const { preferences, updatePreferences } = usePreferences();
  const volume = soundboardVolumePercent(preferences.soundboardVolume);
  const VolumeIcon = volume === 0 ? VolumeX : volume < 100 ? Volume1 : Volume2;

  return (
    <div className="flex items-center gap-2 border-t border-foreground/10 px-3 py-2">
      <button
        type="button"
        onClick={() =>
          updatePreferences({
            soundboardVolume: volume === MIN_VOLUME_PERCENT ? DEFAULT_VOLUME_PERCENT : MIN_VOLUME_PERCENT,
          })
        }
        className="rounded-md p-1 text-foreground/70 hover:bg-foreground/10 hover:text-foreground"
        title={volume === 0 ? "Unmute soundboard" : "Mute soundboard"}
        aria-label={volume === 0 ? "Unmute soundboard" : "Mute soundboard"}>
        <VolumeIcon size={16} />
      </button>
      <input
        type="range"
        aria-label="Soundboard volume"
        title="How loud soundboard clips play for you, everyone's and your own"
        min={MIN_VOLUME_PERCENT}
        max={MAX_SOUND_VOLUME_PERCENT}
        step={VOLUME_STEP_PERCENT}
        value={volume}
        onChange={(event) =>
          updatePreferences({ soundboardVolume: soundboardVolumePercent(Number(event.target.value)) })
        }
        className="min-w-0 flex-1 cursor-pointer accent-[var(--primary)]"
      />
      <output className="w-9 text-right text-xs tabular-nums text-foreground/70">{volume}%</output>
    </div>
  );
}
