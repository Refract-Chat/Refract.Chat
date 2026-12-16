import { GlassModal, GlassModalContent, GlassModalHeader, GlassModalTitle } from "./ui/glass-modal";
import { Button } from "./ui/button";
import { UserAvatar } from "./UserAvatar";

interface UnfriendDialogProps {
  userId: number | null;
  username?: string;
  onCancel: () => void;
  onConfirm: (userId: number) => void;
}

/**
 * Confirmation before removing a friend.
 *
 * Deliberately has no "don't ask me again": unfriending is rare and not easily
 * undone from this side, since getting back requires the other person to accept
 * a new request.
 */
export function UnfriendDialog({ userId, username, onCancel, onConfirm }: UnfriendDialogProps) {
  const displayName = username ?? "this user";

  return (
    <GlassModal open={userId !== null} onOpenChange={(open) => !open && onCancel()}>
      <GlassModalContent className="max-w-md">
        <GlassModalHeader>
          <GlassModalTitle>Remove {displayName}?</GlassModalTitle>
        </GlassModalHeader>

        <div className="flex items-center gap-3">
          {userId !== null && (
            <UserAvatar
              userId={userId}
              name={displayName}
              size="md"
              avatarClassName="w-10 h-10 border border-foreground/10"
            />
          )}
          <p className="text-sm text-foreground/70">
            This will probably make them sad <span aria-hidden="true">:(</span>
          </p>
        </div>

        <p className="text-sm text-foreground/50">
          You will both be removed from each other&apos;s friend lists. Your conversation history stays where it is, and
          either of you can send a new friend request later.
        </p>

        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={onCancel}>
            Keep them
          </Button>
          <Button variant="destructive" onClick={() => userId !== null && onConfirm(userId)}>
            Remove friend
          </Button>
        </div>
      </GlassModalContent>
    </GlassModal>
  );
}
