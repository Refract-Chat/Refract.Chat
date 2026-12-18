import { isAxiosError, type AxiosError } from "axios";

import { MAX_GROUP_CONVERSATION_MEMBERS } from "./const.js";

/**
 * error codes for API responses -used for i18n and consistent error handling across all endpoints
 */

export type IErrorCode =
  // Validation errors
  | "content_required"
  | "username_required"
  | "name_required"
  | "search_query_required"
  | "image_required"
  | "invalid_user_id"
  | "invalid_friendship_id"
  | "invalid_blocked_id"
  | "invalid_server_id"
  | "invalid_channel_id"
  | "invalid_category_id"
  | "invalid_role_id"
  | "invalid_parameters"
  | "channel_id_required"
  | "invalid_preferences"
  | "invalid_location"
  | "invalid_location_search"

  // Auth errors
  | "refresh_token_required"
  | "invalid_refresh_token"
  | "invalid_token"
  | "invalid_token_type"
  | "invalid_or_expired_token"
  | "session_login_required"
  | "push_unavailable"

  // Not found errors
  | "not_found"
  | "user_not_found"
  | "server_not_found"
  | "channel_not_found"
  | "category_not_found"
  | "message_not_found"
  | "pin_not_found"
  | "role_not_found"
  | "member_not_found"
  | "activity_not_found"
  | "auth_method_not_found"
  | "sign_in_not_found"

  // Conflict/State errors
  | "vault_conflict"
  | "last_channel_member"
  | "already_member"
  | "not_a_member"
  | "owner_cannot_leave"
  | "already_pinned"
  | "cannot_create_private_channel_with_yourself"
  | "can_only_message_friends"
  | "messaging_blocked"
  | "messaging_not_allowed"
  // `/buzz` outside a private channel, or again inside its cooldown
  | "buzz_not_allowed"
  | "buzz_cooldown"
  | "member_already_has_role"
  | "member_does_not_have_role"
  | "cannot_delete_role"
  // the owner role follows server ownership; the default role cannot be deleted
  | "system_role_locked"
  // a role can only be given permissions its editor has
  | "permission_not_held"
  // role names are unique within a server
  | "role_name_taken"
  // usernames are unique within an instance, ignoring case
  | "username_taken"
  // the account's email address is registered to another account
  | "email_taken"
  // this account already has a sign-in method of that kind (one email, one per provider)
  | "auth_method_already_linked"
  // the provider identity belongs to a different account
  | "auth_method_taken"
  // the action needs a password, and this account only signs in with OAuth providers
  | "no_password_method"
  // removing the method would leave the account with no usable way to sign in
  | "last_auth_method"
  // servers and channels owned by another instance are changed there, not through our copy
  | "remote_object_readonly"
  | "user_banned"
  // server invites sent as messages
  | "can_only_invite_friends"
  | "invite_already_sent"
  | "invite_not_found"
  // whoever sent it can no longer invite to that server, or it no longer exists
  | "invite_no_longer_valid"
  | "ban_not_found"
  // sending again inside a channel's slow mode
  | "slow_mode"
  // a voice channel at its user limit
  | "channel_full"
  // a group conversation already holds MAX_GROUP_CONVERSATION_MEMBERS people
  | "group_too_large"
  // activities: only people in the call use them, one at a time
  | "not_in_call"
  | "activity_in_progress"
  | "invite_link_not_found"
  // expired, or used as many times as it allows
  | "invite_link_expired"
  // the instance has no GIF provider configured
  | "gifs_disabled"
  // polls go in server text channels and group chats only
  | "polls_not_allowed"
  | "poll_not_found"
  // voting has closed, or the poll was ended early
  | "poll_closed"

  // Permission/Authorization errors
  | "insufficient_permissions"
  | "unauthorized"
  | "account_denied"
  | "account_pending"
  // a copy of someone from another instance: they sign in there, never here
  | "remote_account"
  | "rate_limited"
  // a verification email went out too recently to send another
  | "email_verification_cooldown"
  // the instance has banned the address this request came from
  | "ip_banned"

  // Federation: talking to other instances
  | "federation_disabled"
  // the other instance is blocked here, or not on this instance's allow list
  | "federation_instance_blocked"
  // the other instance could not be reached, or answered with something unusable
  | "federation_instance_unreachable"
  // a request signed by another instance failed verification
  | "federation_signature_invalid"
  // the other instance, or the new key it signs with, waits for an admin here to approve it
  | "instance_pending_approval"
  // another instance named something with a GUID already given to something else
  | "guid_conflict"
  // the other instance shows a new signing key, which waits for an admin here to accept it
  | "federation_key_pending"
  // the other instance hasn't approved this one (or the new key it signs with) yet
  | "federation_remote_pending"
  // the other instance blocks this one
  | "federation_remote_blocked"
  // the other instance could not verify this one's signature: it holds a different key for it
  | "federation_remote_key_rejected"
  // the other instance does not connect to other instances
  | "federation_remote_disabled"
  // the other instance took a delivery and refused it
  | "federation_remote_rejected"
  // that instance runs a version that can't take this change from another instance
  | "federation_manage_unsupported"

  // Client transport errors (no HTTP response)
  | "network_error"

  // Server errors
  | "failed_to_delete_message"
  // the GIF provider failed or could not be reached
  | "gif_provider_unavailable"
  | "search_unavailable"
  | "location_provider_unavailable"
  | "internal_server_error";

export interface IApiErrorResponse {
  code: IErrorCode;
  message?: string; // optional additional context
}

type ApiErrorPayload = {
  error?: IApiErrorResponse;
  code?: IErrorCode;
  message?: string;
};

export function isApiErrorResponse(error: unknown): error is IApiErrorResponse {
  return (
    !!error && typeof error === "object" && "code" in error && typeof (error as { code?: unknown }).code === "string"
  );
}

export function toApiErrorResponse(
  error: unknown,
  fallbackCode: IErrorCode = "internal_server_error",
  fallbackMessage?: string,
): IApiErrorResponse {
  const axiosError = error as AxiosError<ApiErrorPayload> | undefined;
  const payload = axiosError?.response?.data;

  if (payload?.error?.code) {
    return withErrorMessage(payload.error);
  }

  if (payload?.code) {
    return withErrorMessage({
      code: payload.code,
      message: payload.message,
    });
  }

  // Axios also has a `code` (e.g. ERR_BAD_REQUEST). It is a transport code,
  // never the application's code. Read the response envelope first.
  if (isApiErrorResponse(error) && error.code in API_ERROR_MESSAGES) {
    return withErrorMessage(error);
  }

  // Browsers deliberately hide the exact cause (offline, blocked request,
  // CORS, etc.). Preserve the distinction without claiming a server failure.
  if (isAxiosError(error) && !error.response && error.code === "ERR_NETWORK") {
    return withErrorMessage({ code: "network_error" });
  }
  if (isAxiosError(error) && !error.response && (error.code === "ECONNABORTED" || error.code === "ETIMEDOUT")) {
    return withErrorMessage({
      code: "network_error",
      message: "The instance took too long to respond. Please try again.",
    });
  }

  const status = axiosError?.response?.status;
  const code =
    status === 401
      ? "unauthorized"
      : status === 403
        ? "insufficient_permissions"
        : status === 429
          ? "rate_limited"
          : fallbackCode;
  return withErrorMessage({ code, message: fallbackMessage });
}

/** Safe defaults shared by HTTP responses and every SDK consumer. */
export const API_ERROR_MESSAGES: Record<IErrorCode, string> = {
  vault_conflict: "Your vault already exists or changed on another device. Reload before saving.",
  content_required: "Enter a message before sending.",
  username_required: "Enter a username.",
  name_required: "Enter a name.",
  search_query_required: "Enter something to search for.",
  image_required: "Choose an image to upload.",
  invalid_user_id: "Choose a valid user.",
  invalid_friendship_id: "That friend request is no longer available. Refresh your friends list.",
  invalid_blocked_id: "Choose a valid user to unblock.",
  invalid_server_id: "Choose a valid server.",
  invalid_channel_id: "Choose a valid channel.",
  invalid_category_id: "Choose a valid category.",
  invalid_role_id: "Choose a valid role.",
  invalid_parameters: "Check the information you entered and try again.",
  channel_id_required: "Choose a channel first.",
  invalid_preferences: "Those settings could not be saved. Check their values and try again.",
  invalid_location: "Choose a valid city.",
  invalid_location_search: "Choose a country and enter at least two city characters.",
  location_provider_unavailable: "The server could not reach the city search service. Please try again shortly.",
  refresh_token_required: "Please sign in again.",
  invalid_refresh_token: "Your session has expired. Please sign in again.",
  invalid_token: "That link or session is invalid. Request a new link or sign in again.",
  invalid_token_type: "This token cannot be used for that action. Please sign in again.",
  invalid_or_expired_token: "That link has expired or already been used. Request a new one.",
  session_login_required: "Sign in again on this device to continue.",
  push_unavailable: "This instance cannot send push notifications yet. Ask an administrator to set it up.",
  not_found: "That item no longer exists or is unavailable to you.",
  user_not_found: "No user matches that username or ID.",
  server_not_found: "That server no longer exists or is unavailable to you.",
  channel_not_found: "That channel no longer exists or is unavailable to you.",
  last_channel_member: "You are the last member. Confirm deleting this conversation and its messages to leave.",
  category_not_found: "That category no longer exists or is unavailable to you.",
  message_not_found: "That message no longer exists or is unavailable to you.",
  pin_not_found: "That pinned message is no longer available.",
  role_not_found: "That role no longer exists. Refresh the role list.",
  member_not_found: "That user is no longer a member of this server.",
  already_member: "That user is already a member of this server.",
  not_a_member: "You must join this server before taking that action.",
  owner_cannot_leave: "Transfer ownership before leaving the server.",
  already_pinned: "That message is already pinned.",
  cannot_create_private_channel_with_yourself: "Choose someone else to message.",
  can_only_message_friends: "Add this person as a friend before sending a private message.",
  messaging_blocked: "You cannot message this user while a block is in place.",
  messaging_not_allowed: "This person only accepts messages from people their settings allow.",
  buzz_not_allowed: "Buzz is not available in this conversation.",
  buzz_cooldown: "Wait before sending another buzz.",
  member_already_has_role: "This member already has that role.",
  member_does_not_have_role: "This member no longer has that role.",
  cannot_delete_role: "This role cannot be deleted.",
  system_role_locked: "This role is managed by the server and cannot be changed here.",
  permission_not_held: "You can only grant permissions that you hold yourself.",
  role_name_taken: "A role already uses that name. Choose another name.",
  username_taken: "That username is already taken on this instance. Choose another.",
  email_taken: "That email address is already used by another account.",
  auth_method_already_linked: "This account already has a sign-in method of that kind.",
  auth_method_taken: "That sign-in method is already linked to a different account.",
  no_password_method:
    "This account signs in with an OAuth provider, so it has no password. Add an email and password first.",
  last_auth_method: "Keep at least one sign-in method on your account. Link another one before removing this.",
  auth_method_not_found: "That sign-in method is no longer on your account.",
  sign_in_not_found: "That session has already ended.",
  remote_object_readonly: "This belongs to another instance, so it can only be changed there.",
  federation_disabled: "This instance does not connect to other instances.",
  federation_instance_blocked: "This instance does not connect to that instance.",
  federation_instance_unreachable: "The other instance could not be reached. Please try again later.",
  federation_signature_invalid: "The request could not be verified as coming from that instance.",
  instance_pending_approval: "That instance is waiting for an administrator here to approve it. Try again later.",
  guid_conflict: "That GUID already names something else.",
  federation_key_pending: "That instance changed its signing key. An administrator here must accept the new key.",
  federation_remote_pending: "That instance hasn't approved this one yet. Try again once its administrator has.",
  federation_remote_blocked: "That instance does not accept anything from this one.",
  federation_remote_key_rejected: "That instance does not recognise this instance's signing key.",
  federation_remote_disabled: "That instance does not connect to other instances.",
  federation_remote_rejected: "That instance refused it.",
  federation_manage_unsupported:
    "That server's instance can't take this change from here yet. It can still be made there.",
  user_banned:
    "This user is banned from the server. A moderator must lift the ban in Server Settings before they can join.",
  can_only_invite_friends: "Add this person as a friend before sending them an invitation.",
  invite_already_sent: "An invitation is already waiting for this user.",
  invite_not_found: "That invitation is no longer available.",
  invite_no_longer_valid: "That invitation is no longer valid. Ask for a new invitation.",
  ban_not_found: "That ban has already expired or been lifted.",
  slow_mode: "Slow mode is enabled. Wait before sending another message.",
  channel_full: "This voice channel is full. Try another channel or wait for a space.",
  invite_link_not_found: "That invite link does not exist or has been revoked.",
  invite_link_expired: "That invite link has expired or reached its use limit. Ask for a new link.",
  gifs_disabled: "GIF search is disabled on this instance.",
  polls_not_allowed: "Polls can only be posted in text channels and group chats.",
  poll_not_found: "That poll no longer exists.",
  poll_closed: "This poll has ended, so votes can no longer change.",
  insufficient_permissions: "You do not have permission to do that. Ask a server or instance administrator for access.",
  unauthorized: "Please sign in to continue. Your session may have expired.",
  account_denied: "Your account has been denied access. Contact your instance administrator.",
  account_pending: "Your account is awaiting approval or email verification. Complete sign-in to continue.",
  remote_account: "This account belongs to another instance. Sign in there instead.",
  rate_limited: "Too many requests. Wait a moment and try again.",
  email_verification_cooldown: "A verification email was sent recently. Wait a moment before requesting another.",
  activity_not_found: "That activity is no longer available.",
  not_in_call: "Join the call first.",
  activity_in_progress: "Another activity is open in this call. Whoever started it can end it.",
  group_too_large: `A group conversation can hold at most ${MAX_GROUP_CONVERSATION_MEMBERS} people.`,
  ip_banned: "This network address has been banned from this instance.",
  failed_to_delete_message: "The message could not be deleted. Please try again.",
  gif_provider_unavailable: "GIF search is temporarily unavailable. Please try again later.",
  network_error:
    "Couldn't reach the instance. Check your connection and browser request-blocking settings, then retry.",
  search_unavailable: "Message search is temporarily unavailable. Please try again shortly.",
  internal_server_error:
    "Something went wrong. Please try again. If it continues, contact your instance administrator.",
};

function withErrorMessage(error: IApiErrorResponse): IApiErrorResponse {
  return {
    code: error.code,
    message: error.message || API_ERROR_MESSAGES[error.code] || API_ERROR_MESSAGES.internal_server_error,
  };
}
