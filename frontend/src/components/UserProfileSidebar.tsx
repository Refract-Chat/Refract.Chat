import { useMemo } from "react";
import { Undo2 } from "lucide-react";

import { profileScopeKey } from "../lib/profileStyle";
import { cn } from "./ui/utils";
import { useProfileViewModel, type ProfileActions } from "./profile/model";
import { ProfileView } from "./profile/ProfileView";
import { selectionStore } from "../lib/stores/selectionStore";

interface UserProfileSidebarProps {
  userId: number;
  open: boolean;
  onClose: () => void;
  /** opens someone's full profile: the person here, or one of your mutual friends */
  onOpenProfile?: (userId: number) => void;
}

/**
 * The full-height profile beside a direct message. Its background picture, when
 * the person has one, fills it from top to bottom.
 */
export function UserProfileSidebar({ userId, open, onClose, onOpenProfile }: UserProfileSidebarProps) {
  const { selectServer } = selectionStore;
  const model = useProfileViewModel(userId);

  const actions = useMemo<ProfileActions>(
    () => ({ openServer: (serverId) => selectServer(serverId), openUser: onOpenProfile }),
    [selectServer, onOpenProfile],
  );

  if (!model) return null;

  return (
    <div
      data-shell-divider
      className={cn(
        "flex shrink-0 flex-col overflow-hidden border-border bg-card/40 transition-all duration-300 ease-in-out",
        open ? "w-72 translate-x-0 border-l opacity-100" : "pointer-events-none w-0 translate-x-2 border-l-0 opacity-0",
      )}
      aria-hidden={!open}
      inert={!open}>
      <button
        type="button"
        onClick={onClose}
        aria-label="Back"
        className="group flex w-72 shrink-0 items-center gap-2 border-b border-border bg-card px-4 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
        <Undo2 size={16} aria-hidden="true" className="transition-transform motion-safe:group-hover:-translate-x-0.5" />
        Back
      </button>
      <ProfileView
        model={model}
        surface="panel"
        scope={profileScopeKey(userId)}
        actions={actions}
        scrolls
        className="min-h-0 flex-1 w-72"
        controls={
          onOpenProfile
            ? {
                bottom: (
                  <button
                    type="button"
                    onClick={() => onOpenProfile(userId)}
                    className="w-full rounded-lg bg-foreground/10 py-2 text-xs font-medium text-foreground transition-colors hover:bg-foreground/15">
                    View full profile
                  </button>
                ),
              }
            : undefined
        }
      />
    </div>
  );
}
