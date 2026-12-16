import { toast } from "sonner";
import { api, MediaType, toApiErrorResponse, type IUserStatus } from "@refract-chat/sdk";

import { useAuth } from "../contexts/AuthContext";
import { showCredentialChangeWarning, toastAfterSignOut } from "../lib/credentialChange";
import { uploadMediaFile } from "../lib/media";
import { userStore } from "../lib/stores/userStore";
import { useInstanceConfig } from "./useInstanceConfig";
import { useStableActions } from "./useStableActions";

/**
 * What the signed-in user can change about their own account. Changing the
 * password or deleting the account ends every session, this one included.
 */
export function useAccountActions() {
  const { user, refreshUser, logout, updateUser } = useAuth();
  const { uploadLimits } = useInstanceConfig();

  return useStableActions({
    async uploadUserIcon(file: File) {
      try {
        const res = await uploadMediaFile(MediaType.USER_ICON, file, uploadLimits);
        await api.user.updateUserProfile({ icon: res.media.id });
        // refresh user info so icon/url gets updated
        if (refreshUser) await refreshUser();
      } catch (error) {
        console.error("Failed to upload user icon:", error);
        throw error;
      }
    },

    async uploadUserBanner(file: File) {
      try {
        const res = await uploadMediaFile(MediaType.USER_BANNER, file, uploadLimits);
        await api.user.updateUserProfile({ banner: res.media.id });
        if (refreshUser) await refreshUser();
      } catch (error) {
        console.error("Failed to upload user banner:", error);
        throw error;
      }
    },

    // `currentPassword` is needed for an email sign-in
    async deleteAccount(currentPassword?: string) {
      try {
        const response = await api.user.deleteAccount(currentPassword);
        // the account and every session are gone, so success ends at the login screen
        toastAfterSignOut(() => {
          toast.success("Your account has been deleted.");
          showCredentialChangeWarning(response);
        });
        logout();
      } catch (error) {
        console.error("Failed to delete account:", toApiErrorResponse(error).code);
        throw error;
      }
    },

    async setUserStatus(activeStatus: IUserStatus, statusMessage?: string | null, statusEmoji?: string | null) {
      try {
        const response = await api.user.updateStatus({ activeStatus, statusMessage, statusEmoji });
        if (!response.success) return;
        // The server preserves omitted fields and clears explicit nulls. Use
        // its saved record, even if the socket is disconnected.
        const saved = {
          activeStatus: response.activeStatus,
          statusMessage: response.statusMessage,
          statusEmoji: response.statusEmoji,
          mobilePlatform: response.mobilePlatform ?? null,
        };
        if (user) userStore.setPresence(user.id, saved);
        updateUser(saved);
      } catch (error) {
        console.error("failed to update user activeStatus:", error);
        throw error;
      }
    },

    async changePassword(currentPassword: string, newPassword: string) {
      try {
        const response = await api.auth.changePassword(currentPassword, newPassword);
        // every session was revoked, this one included
        toastAfterSignOut(() => {
          toast.success("Password changed. Sign in with your new password.");
          showCredentialChangeWarning(response);
        });
        logout();
      } catch (error) {
        console.error("Failed to change password:", toApiErrorResponse(error).code);
        throw error;
      }
    },
  });
}
