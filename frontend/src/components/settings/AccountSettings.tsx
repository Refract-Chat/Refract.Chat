import { useCurrentUser } from "../../hooks/useCurrentUser";
import { UserAvatar } from "../UserAvatar";
import { UsernameSettings } from "./UsernameSettings";
import { AuthMethodsSettings } from "./AuthMethodsSettings";
import { DeleteAccountSettings } from "./DeleteAccountSettings";

export function AccountSettings({ onEditProfile }: { onEditProfile: () => void }) {
  const currentUser = useCurrentUser();

  if (!currentUser) return null;

  return (
    <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
      <div className="bg-gradient-to-r from-indigo-900/50 to-purple-900/50 rounded-xl p-6 border border-foreground/10">
        <div className="flex items-center gap-4">
          <UserAvatar user={currentUser} size="2xl" />
          <div className="flex-1">
            <h3 className="text-xl font-bold text-foreground">{currentUser.displayName || currentUser.username}</h3>
            <p className="text-foreground/60">@{currentUser.username}</p>
          </div>
          <button
            onClick={onEditProfile}
            className="ml-auto bg-[var(--button-bg)] text-[var(--button-text)] hover:opacity-90 px-4 py-2 rounded-md font-medium text-sm transition-opacity">
            Edit Profile
          </button>
        </div>
      </div>

      <div className="space-y-4">
        <UsernameSettings />
        <AuthMethodsSettings />
      </div>

      <DeleteAccountSettings />
    </div>
  );
}
