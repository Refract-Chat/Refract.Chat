import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { Columns2 } from "lucide-react";

import { callDrop, type CallDropZone } from "../../lib/callDrop";

/**
 * While a call's floating window is held (the call panel, or a stream's or
 * the activity's mini window), the place in this conversation to let go of it,
 * which opens the call beside the conversation in split view.
 *
 * A target in the middle of the conversation rather than the whole of it, so
 * the windows can still be moved anywhere over a conversation, corners included.
 */
export function CallDropTarget({ channelId, serverId }: { channelId: number; serverId: number | null }) {
  const { drag, over } = useSyncExternalStore(callDrop.subscribe, callDrop.get);
  const target = useRef<HTMLDivElement>(null);
  const zone = useRef<CallDropZone | null>(null);
  // the call's own conversation already has it
  const offered = !!drag && drag.channelId !== channelId;
  useLayoutEffect(() => {
    if (!offered || !target.current) return;
    const next: CallDropZone = { channelId, serverId, element: target.current };
    zone.current = next;
    const remove = callDrop.register(next);
    return () => {
      remove();
      zone.current = null;
    };
  }, [offered, channelId, serverId]);
  if (!offered) return null;
  return (
    // the pointer is the dragged window's: the target only shows where it is
    <div className="shell-call-drop" aria-hidden="true">
      <div
        ref={target}
        className="shell-call-drop-target"
        data-call-drop-target
        data-over={(!!over && over === zone.current) || undefined}>
        <Columns2 size={22} aria-hidden />
        <strong>Open beside this conversation</strong>
        <span>Drop {drag.label} here</span>
      </div>
    </div>
  );
}
