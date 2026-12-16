import { RESTClient } from "../client.js";
import {
  IApiResponse,
  IAuthResponse,
  IRegisterResponse,
  IGetCurrentUserResponse,
  IRefreshTokenResponse,
  IUpdatePasswordResponse,
  IRequestPasswordResetResponse,
  IResetPasswordResponse,
  IBlockResetResponse,
  IOAuthAuthorizeUrlResponse,
  IHandoffPendingResponse,
  IEmailVerifyResponse,
  ICheckApprovalStatusResponse,
  IUpdateEmailResponse,
  IAuthMethodsResponse,
  IListSignInsResponse,
  IRevokeSignInsResponse,
} from "../types/api.response.js";

export class AuthEndpoint {
  constructor(private client: RESTClient) {}

  /**
   * `persistent` asks for a sign-in that lasts until it is signed out or
   * revoked ("remember me", and the mobile app's), rather than one that lapses
   * after `auth.sessionIdleDays` without use. Every call that can sign someone
   * in takes it.
   */
  async login(email: string, password: string, options: { persistent?: boolean } = {}): Promise<IAuthResponse> {
    return this.client.post<IAuthResponse>("/auth/email/login", {
      email,
      password,
      ...(options.persistent ? { persistent: true } : {}),
    });
  }

  async register(email: string, password: string, options: { persistent?: boolean } = {}): Promise<IRegisterResponse> {
    return this.client.post<IRegisterResponse>("/auth/email/register", {
      email,
      password,
      ...(options.persistent ? { persistent: true } : {}),
    });
  }

  // exchanges a REFRESH token for a new SESSION token and a new refresh token, which replaces it
  async refreshSession(refreshToken: string): Promise<IRefreshTokenResponse> {
    return this.client.post<IRefreshTokenResponse>("/auth/email/refresh", { refreshToken }, { timeout: 15_000 });
  }

  /**
   * End this sign-in on the server: its refresh token, every session made
   * from it, and the push registration of the device it was on. Needs only the
   * refresh token, so it works after the session has run out. Idempotent.
   */
  async logout(refreshToken: string): Promise<IApiResponse> {
    return this.client.post<IApiResponse>("/auth/logout", { refreshToken }, { timeout: 10000 });
  }

  async getCurrentUser(): Promise<IGetCurrentUserResponse> {
    return this.client.get<IGetCurrentUserResponse>("/user", { timeout: 15_000 });
  }

  async changePassword(currentPassword: string, newPassword: string): Promise<IUpdatePasswordResponse> {
    return this.client.post<IUpdatePasswordResponse>("/auth/email/password", {
      currentPassword,
      newPassword,
    });
  }

  async requestPasswordReset(email: string): Promise<IRequestPasswordResetResponse> {
    return this.client.post<IRequestPasswordResetResponse>("/auth/email/reset/request", {
      email,
    });
  }

  async resetPassword(resetToken: string, newPassword: string): Promise<IResetPasswordResponse> {
    return this.client.post<IResetPasswordResponse>("/auth/email/reset/complete", {
      resetToken,
      newPassword,
    });
  }

  async blockPasswordResets(days: number): Promise<IBlockResetResponse> {
    return this.client.post<IBlockResetResponse>("/auth/email/reset/block", {
      days,
    });
  }

  // loginToken authorises the request while sign-in is held at the verification interstitial,
  // when the client has no session token yet
  async requestEmailVerification(email: string, loginToken?: string): Promise<IEmailVerifyResponse> {
    const config = loginToken ? { headers: { Authorization: `Bearer ${loginToken}` } } : undefined;
    return this.client.post<IEmailVerifyResponse>("/auth/email/verify/request", { email }, config);
  }

  async verifyEmail(validationToken: string): Promise<IEmailVerifyResponse> {
    return this.client.post<IEmailVerifyResponse>("/auth/email/verify/complete", {
      validationToken,
    });
  }

  async getOAuthLoginUrl(provider: string, handoffChallenge?: string): Promise<IOAuthAuthorizeUrlResponse> {
    const config: any = handoffChallenge ? { params: { handoff_challenge: handoffChallenge } } : {};
    return this.client.get<IOAuthAuthorizeUrlResponse>(`/auth/oauth/${provider}/login`, config);
  }

  /** run by the browser after the provider redirects back; leaves the outcome for the waiting client */
  async completeOAuthHandoff(
    provider: string,
    state: string,
    result: { code: string } | { error: string },
  ): Promise<IApiResponse> {
    return this.client.post<IApiResponse>(`/auth/oauth/${provider}/handoff/complete`, { state, ...result });
  }

  /** the waiting client's check; the verifier goes in the body so it stays out of URLs and logs */
  async pollLoginHandoff(
    verifier: string,
    options: { persistent?: boolean } = {},
  ): Promise<IAuthResponse | IHandoffPendingResponse> {
    return this.client.post<IAuthResponse | IHandoffPendingResponse>("/auth/handoff/poll", {
      verifier,
      ...(options.persistent ? { persistent: true } : {}),
    });
  }

  async oauthCallback(
    provider: string,
    code: string,
    state: string,
    options: { persistent?: boolean } = {},
  ): Promise<IAuthResponse> {
    const config: any = { params: { code, state, ...(options.persistent ? { persistent: "true" } : {}) } };
    return this.client.get<IAuthResponse>(`/auth/oauth/${provider}/callback`, config);
  }

  async checkLoginStatus(loginToken: string): Promise<IAuthResponse> {
    return this.client.post<IAuthResponse>("/auth/email/check", {
      loginToken,
    });
  }

  /**
   * Sends a link to the new address. The account keeps its current email until
   * that link is used, so a mistyped or unwanted address changes nothing.
   */
  async requestEmailChange(email: string, password: string): Promise<IApiResponse> {
    return this.client.post<IApiResponse>("/auth/email/change/request", { email, password });
  }

  /** Changes the email to the address the link was sent to. Ends every sign-in on the account. */
  async completeEmailChange(validationToken: string): Promise<IUpdateEmailResponse> {
    return this.client.post<IUpdateEmailResponse>("/auth/email/change/complete", { validationToken });
  }

  /** Adds an email and password to an account that signs in only with OAuth providers. */
  async requestAddEmail(email: string, password: string): Promise<IApiResponse> {
    return this.client.post<IApiResponse>("/auth/email/add", { email, password });
  }

  /** Completes from the emailed link. Nothing about the account is returned; refresh the user to see the method. */
  async completeAddEmail(validationToken: string): Promise<IApiResponse> {
    return this.client.post<IApiResponse>("/auth/email/add/complete", { validationToken });
  }

  /**
   * Starts linking a provider to the signed-in account. Needs the current
   * password when the account has one. The returned URL is opened in the browser.
   */
  async startOAuthLink(
    provider: string,
    options: { currentPassword?: string; handoffChallenge?: string } = {},
  ): Promise<IOAuthAuthorizeUrlResponse> {
    return this.client.post<IOAuthAuthorizeUrlResponse>(`/auth/oauth/${provider}/link`, {
      ...(options.currentPassword !== undefined ? { currentPassword: options.currentPassword } : {}),
      ...(options.handoffChallenge ? { handoffChallenge: options.handoffChallenge } : {}),
    });
  }

  /** Completes a link started in this app, from the code the provider's callback page relayed. */
  async completeOAuthLink(provider: string, state: string, code: string): Promise<IAuthMethodsResponse> {
    return this.client.post<IAuthMethodsResponse>(`/auth/oauth/${provider}/link/complete`, { state, code });
  }

  /** The desktop app's check for a link finished in the system browser. The verifier goes in the body. */
  async pollOAuthLink(provider: string, verifier: string): Promise<IAuthMethodsResponse | IHandoffPendingResponse> {
    return this.client.post<IAuthMethodsResponse | IHandoffPendingResponse>(`/auth/oauth/${provider}/link/poll`, {
      verifier,
    });
  }

  /**
   * Removes a sign-in method. The account must keep at least one usable method.
   * Sign-ins stay active; the user can end them separately from Sessions.
   */
  async removeAuthMethod(id: number, currentPassword?: string): Promise<IAuthMethodsResponse> {
    return this.client.post<IAuthMethodsResponse>(`/auth/methods/${id}/remove`, { currentPassword });
  }

  async listSignIns(): Promise<IListSignInsResponse> {
    return this.client.get<IListSignInsResponse>("/auth/sign-ins");
  }

  /** Ends one sign-in other than the current one. Use logout for the current one. */
  async revokeSignIn(id: string): Promise<IApiResponse> {
    return this.client.delete<IApiResponse>(`/auth/sign-ins/${encodeURIComponent(id)}`);
  }

  /** Ends every sign-in except the current one. */
  async revokeOtherSignIns(): Promise<IRevokeSignInsResponse> {
    return this.client.delete<IRevokeSignInsResponse>("/auth/sign-ins");
  }
}
