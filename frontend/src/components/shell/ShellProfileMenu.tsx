import { useRef, useState } from "react";
import { ChevronDown, LogOut, MessageSquareX, Settings, UserRound } from "lucide-react";
import { toast } from "sonner";
import { emojiToken, MAX_STATUS_MESSAGE_LENGTH, type IUserStatus } from "@refract-chat/sdk";
import { useAuth } from "../../contexts/AuthContext";
import { useAccountActions } from "../../hooks/useAccountActions";
import { useUserLookup } from "../../hooks/useUsers";
import { useCurrentUser, useOwnStatus } from "../../hooks/useCurrentUser";
import { emojiStore } from "../../lib/stores/emojiStore";
import type { EmojiSelection } from "../EmojiPickerPanel";
import { StatusEmoji } from "../PortableEmoji";
import { Button } from "../ui/button";
import { UserAvatar } from "../UserAvatar";
import { UserProfileDialog } from "../UserProfileDialog";
import { EmojiPickerButton } from "../ui/emoji-picker-button";
import { Input } from "../ui/input";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";
import { useShell } from "./ShellContext";

const STATUSES: { value: IUserStatus; label: string; dot: string }[] = [
  { value: "online", label: "Online", dot: "bg-green-500" },
  { value: "idle", label: "Away", dot: "bg-yellow-500" },
  { value: "busy", label: "Busy", dot: "bg-orange-500" },
  { value: "dnd", label: "Do not disturb", dot: "bg-red-500" },
  { value: "offline", label: "Invisible", dot: "bg-gray-500" },
];

export function ShellProfileMenu() {
  const { setUserStatus } = useAccountActions();
  const { getUser } = useUserLookup();
  const currentUser = useCurrentUser();
  const currentUserStatus = useOwnStatus();
  const { logout } = useAuth();
  const { openSettings } = useShell();
  const [profileOpen, setProfileOpen] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [statusEmoji, setStatusEmoji] = useState("");
  const [savedStatusMessage, setSavedStatusMessage] = useState("");
  const [savedStatusEmoji, setSavedStatusEmoji] = useState("");
  const [statusSaving, setStatusSaving] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  if (!currentUser) return null;

  const liveUser = { ...currentUser, ...getUser(currentUser.id) };
  const displayName = currentUser.displayName || currentUser.username;
  const status = STATUSES.find((item) => item.value === currentUserStatus) ?? STATUSES[0];
  // a new presence keeps the status message; clearing the message keeps the presence
  const changeStatus = async (next: IUserStatus, clearMessage = false) => {
    if (statusSaving) return;
    setStatusSaving(true);
    try {
      await setUserStatus(next, clearMessage ? null : undefined, clearMessage ? null : undefined);
    } catch {
      toast.error("Couldn't change your status. Try again.");
    } finally {
      setStatusSaving(false);
    }
  };

  const selectStatusEmoji = (_text: string, selection: EmojiSelection) => {
    if ("emoji" in selection) return setStatusEmoji(selection.emoji);
    const custom = emojiStore.byId(selection.customEmojiId);
    if (!custom?.media) return;
    setStatusEmoji(emojiToken({ name: custom.name, mediaGuid: custom.media.guid, extension: custom.media.extension }));
  };

  const statusDirty = statusMessage !== savedStatusMessage || statusEmoji !== savedStatusEmoji;

  const saveCustomStatus = async () => {
    if (!statusDirty || statusSaving) return;

    const message = statusMessage.trim();
    const emoji = statusEmoji.trim();
    setStatusSaving(true);
    try {
      await setUserStatus(currentUserStatus, message || null, emoji || null);
      setStatusMessage(message);
      setStatusEmoji(emoji);
      setSavedStatusMessage(message);
      setSavedStatusEmoji(emoji);
    } catch {
      toast.error("Couldn't save your custom status. Try again.");
    } finally {
      setStatusSaving(false);
    }
  };

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button
            ref={triggerRef}
            type="button"
            className="shell-profile-button flex shrink-0 items-center gap-1.5 rounded-full p-1 transition-colors hover:bg-foreground/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
            aria-label="User profile"
            title={`${displayName}'s profile and account`}>
            <UserAvatar user={liveUser} activeStatus={currentUserStatus} size="sm" showStatus />
            <ChevronDown size={12} aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" sideOffset={8} className="w-60">
          <DropdownMenuLabel className="flex items-center gap-3 py-3">
            <UserAvatar user={currentUser} size="md" />
            <span className="min-w-0">
              <span className="block truncate">{displayName}</span>
              <span className="block truncate text-xs font-normal text-muted-foreground">@{currentUser.username}</span>
            </span>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuSub
            onOpenChange={(open) => {
              if (!open) return;
              const message = liveUser.statusMessage ?? "";
              const emoji = liveUser.statusEmoji ?? "";
              setStatusMessage(message);
              setStatusEmoji(emoji);
              setSavedStatusMessage(message);
              setSavedStatusEmoji(emoji);
            }}>
            <DropdownMenuSubTrigger className="gap-2">
              <span className={`size-2.5 shrink-0 rounded-full ${status.dot}`} aria-hidden />
              <span className="flex-1">Set status</span>
              <span className="text-xs text-muted-foreground">{status.label}</span>
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent className="w-64">
              <DropdownMenuRadioGroup value={status.value}>
                {STATUSES.map((item) => (
                  <DropdownMenuRadioItem
                    key={item.value}
                    value={item.value}
                    disabled={statusSaving}
                    onSelect={() => item.value !== currentUserStatus && changeStatus(item.value)}>
                    <span className={`size-2.5 shrink-0 rounded-full ${item.dot}`} aria-hidden />
                    <span className="flex-1">{item.label}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
              <DropdownMenuSeparator />
              <div className="flex items-center gap-2 p-1" onKeyDown={(event) => event.stopPropagation()}>
                <EmojiPickerButton
                  onEmojiClick={selectStatusEmoji}
                  currentEmoji={statusEmoji && <StatusEmoji emoji={statusEmoji} />}
                />
                <Input
                  value={statusMessage}
                  onChange={(event) => setStatusMessage(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    void saveCustomStatus();
                  }}
                  maxLength={MAX_STATUS_MESSAGE_LENGTH}
                  placeholder="What's on your mind?"
                  aria-label="Custom status message"
                  disabled={statusSaving}
                  className="h-8"
                />
                {statusDirty && (
                  <Button
                    type="button"
                    size="sm"
                    className="h-8 px-3"
                    onClick={() => void saveCustomStatus()}
                    disabled={statusSaving}>
                    {statusSaving ? "Saving..." : "Save"}
                  </Button>
                )}
              </div>
              {(liveUser.statusMessage || liveUser.statusEmoji) && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => changeStatus(status.value, true)}>
                    <MessageSquareX size={16} aria-hidden />
                    Clear status message
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuItem onSelect={() => setProfileOpen(true)}>
            <UserRound size={16} aria-hidden />
            View profile
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={openSettings}>
            <Settings size={16} aria-hidden />
            Settings
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => logout()} variant="destructive">
            <LogOut size={16} aria-hidden />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {profileOpen && (
        <UserProfileDialog
          open={profileOpen}
          onOpenChange={(open) => {
            setProfileOpen(open);
            if (!open) requestAnimationFrame(() => triggerRef.current?.focus());
          }}
          userId={currentUser.id}
          serverId={null}
        />
      )}
    </>
  );
}
