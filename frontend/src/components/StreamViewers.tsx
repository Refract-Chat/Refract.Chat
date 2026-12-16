import { Eye } from "lucide-react";

import { useLivekit } from "../contexts/LivekitContext";
import { useCallPeople } from "../hooks/useCallPeople";
import { UserAvatar } from "./UserAvatar";

/** faces drawn in the badge itself; the rest are counted, and all are listed */
const MAX_FACES = 4;

interface StreamViewersBadgeProps {
  /** livekit identity of the person sharing */
  sharerIdentity: string;
  /** the share is yours */
  isLocal: boolean;
}

/**
 * Who is watching a screen share: a count and their pictures, in the share's
 * title bar, with everyone's names listed beneath it on hover or focus.
 *
 * The list opens inside the stage rather than in a portal, so it still shows
 * when the stage is full screen and nothing outside it is drawn.
 */
export function StreamViewersBadge({ sharerIdentity, isLocal }: StreamViewersBadgeProps) {
  const { streamViewers } = useLivekit();
  const { people } = useCallPeople();
  const viewers = streamViewers[sharerIdentity] ?? [];

  // the sharer sees it from the start, so an empty audience reads as nobody
  // there yet rather than as a missing feature; everyone else once it has one
  if (viewers.length === 0 && !isLocal) return null;

  const watching = viewers.map(
    (identity) =>
      people.find((person) => person.identity === identity) ?? {
        identity,
        name: identity,
        isLocal: false,
        userId: undefined,
      },
  );
  const faces = watching.slice(0, MAX_FACES);
  const more = viewers.length - faces.length;
  const summary =
    viewers.length === 0
      ? isLocal
        ? "No one is watching your stream yet"
        : "No one is watching"
      : `${viewers.length} watching: ${watching.map((viewer) => viewer.name).join(", ")}`;

  return (
    <div data-stream-viewers className="group/viewers relative shrink-0">
      <button
        type="button"
        aria-label={summary}
        className="flex items-center gap-1.5 rounded-full border border-white/20 bg-black/40 py-0.5 pl-2 pr-1 text-xs font-medium text-white/90 transition-colors hover:bg-black/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/50">
        <Eye size={13} className="shrink-0" />
        <span className="tabular-nums">{viewers.length}</span>
        {faces.length > 0 && (
          <span className="ml-0.5 flex items-center -space-x-1">
            {faces.map((viewer) => (
              <UserAvatar
                key={viewer.identity}
                userId={viewer.userId}
                name={viewer.name}
                size="sm"
                avatarClassName="h-4 w-4 border border-black/70"
                fallbackClassName="text-[7px]"
              />
            ))}
            {more > 0 && (
              <span className="relative flex h-4 min-w-4 items-center justify-center rounded-full border border-black/70 bg-white/20 px-1 text-[9px] tabular-nums">
                +{more}
              </span>
            )}
          </span>
        )}
      </button>

      {/* shown while the badge is hovered or focused; the padding bridges the
          gap to it, so moving onto the list does not close it */}
      <div
        aria-hidden
        className="invisible absolute left-0 top-full z-20 pt-2 opacity-0 transition-[opacity,visibility] group-focus-within/viewers:visible group-focus-within/viewers:opacity-100 group-hover/viewers:visible group-hover/viewers:opacity-100">
        <div className="flex max-h-64 w-56 flex-col rounded-lg border border-white/20 bg-black/80 p-1.5 shadow-lg">
          <p className="shrink-0 px-1.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-white/50">
            {viewers.length === 0 ? "No one watching yet" : `${viewers.length} watching`}
          </p>
          {viewers.length > 0 && (
            <ul className="custom-scrollbar min-h-0 overflow-y-auto">
              {watching.map((viewer) => (
                <li key={viewer.identity} className="flex items-center gap-2 rounded-md px-1.5 py-1">
                  <UserAvatar
                    userId={viewer.userId}
                    name={viewer.name}
                    size="sm"
                    avatarClassName="h-6 w-6"
                    fallbackClassName="text-[10px]"
                  />
                  <span className="truncate text-sm text-white/90">
                    {viewer.name}
                    {viewer.isLocal && <span className="text-white/50"> (you)</span>}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
