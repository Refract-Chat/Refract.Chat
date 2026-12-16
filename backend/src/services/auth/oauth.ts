import { AuthorizationCode } from "simple-oauth2";
import { IAuthResponse } from "@refract-chat/sdk";

import database from "../../../models";
const { UserAuthMethod } = database;

import ConfigLibrary from "../../lib/config";
import UserService from "../user";
import TokenService from "../token";
import EmailUserAuthService from "./email";
import type { ISignInDevice } from "../../lib/signInDevice";

import { OAuthProviderConfig } from "../../../types/config";
import { BASE_URL } from "../../lib/const";
import { appLogger } from "../../middleware/logging";

export interface OAuthProfile {
  id: string;
  email?: string;
  name?: string;
  picture?: string;
  [key: string]: unknown;
}

interface OAuthTokens {
  accessToken: string;
  refreshToken?: string;
  idToken?: string;
  expiresIn?: number;
}

export default class OAuthService {
  /**
   * Get and validate OAuth provider configuration
   * Throws error if provider not found or not enabled
   */
  static getProviderConfig(provider: string): OAuthProviderConfig {
    const authMethod = ConfigLibrary.getAuthMethod(provider);

    if (!authMethod || authMethod.methodKey === "email") {
      throw new Error(`OAuth provider '${provider}' is not configured`);
    }

    const oauthConfig = authMethod as OAuthProviderConfig;

    if (!oauthConfig.enabled) {
      throw new Error(`OAuth provider '${provider}' is not enabled`);
    }

    // Validate required fields
    const requiredFields = [
      "oauth.clientId",
      "oauth.clientSecret",
      "oauth.authUrl",
      "oauth.tokenUrl",
      "oauth.userInfoUrl",
      "oauth.idField",
      "oauth.scope",
    ];
    for (const field of requiredFields) {
      const [section, key] = field.split(".");
      const value = oauthConfig[section as keyof OAuthProviderConfig];
      if (section === "oauth") {
        const oauthValue = (value as any)?.[key];
        if (!oauthValue) {
          throw new Error(`OAuth provider '${provider}' is missing required field: ${field}`);
        }
      }
    }

    return oauthConfig;
  }

  /**
   * Create an OAuth2 client for the given provider
   */
  private static createClient(config: OAuthProviderConfig): AuthorizationCode {
    return new AuthorizationCode({
      client: {
        id: config.oauth.clientId,
        secret: config.oauth.clientSecret,
      },
      auth: {
        authorizeHost: new URL(config.oauth.authUrl).origin,
        authorizePath: new URL(config.oauth.authUrl).pathname,
        tokenHost: new URL(config.oauth.tokenUrl).origin,
        tokenPath: new URL(config.oauth.tokenUrl).pathname,
      },
      http: {
        json: "force",
      },
    });
  }

  /**
   * Generate the authorization URL to redirect user to provider
   */
  static getAuthorizationUrl(provider: string, state: string): string {
    const config = this.getProviderConfig(provider);
    const client = this.createClient(config);

    const finalRedirectUri = `${BASE_URL}/oauth/${config.methodKey}/callback`;

    const authorizationUri = client.authorizeURL({
      redirect_uri: finalRedirectUri,
      scope: config.oauth.scope.split(" "),
      state,
    });

    return authorizationUri;
  }

  /**
   * Exchange a code and read who it belongs to; the provider's tokens are not kept
   */
  static async resolveProfile(provider: string, code: string): Promise<OAuthProfile> {
    const tokens = await this.exchangeCodeForTokens(provider, code);
    return this.getUserProfile(provider, tokens.accessToken);
  }

  /**
   * Exchange authorization code for access tokens
   */
  static async exchangeCodeForTokens(provider: string, code: string): Promise<OAuthTokens> {
    const config = this.getProviderConfig(provider);
    const client = this.createClient(config);

    const finalRedirectUri = `${BASE_URL}/oauth/${config.methodKey}/callback`;

    try {
      const tokenResult = await client.getToken({
        code,
        redirect_uri: finalRedirectUri,
      });

      return {
        accessToken: tokenResult.token.access_token as string,
        refreshToken: tokenResult.token.refresh_token as string | undefined,
        idToken: tokenResult.token.id_token as string | undefined,
        expiresIn: tokenResult.token.expires_in as number | undefined,
      };
    } catch (error) {
      appLogger.error("Failed to exchange OAuth code", { provider });
      throw new Error(`Failed to authenticate with ${provider}`);
    }
  }

  /**
   * Fetch user profile from OAuth provider
   */
  static async getUserProfile(provider: string, accessToken: string): Promise<OAuthProfile> {
    const config = this.getProviderConfig(provider);

    try {
      const response = await fetch(config.oauth.userInfoUrl, {
        signal: AbortSignal.timeout(10_000),
        redirect: "error",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: "application/json",
        },
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const profile = (await response.json()) as OAuthProfile;

      // Ensure id field is present (extract from idField)
      if (!profile.id && config.oauth.idField !== "id") {
        const idValue = profile[config.oauth.idField];
        if (idValue) {
          profile.id = String(idValue);
        }
      }

      if (!profile.id) {
        throw new Error(`Profile missing ID field '${config.oauth.idField}'`);
      }

      return profile;
    } catch (error) {
      appLogger.error("Failed to fetch OAuth profile", { provider });
      throw new Error(`Failed to fetch user profile from ${provider}`);
    }
  }

  /**
   * Handle OAuth callback: look up or create user, check for email conflicts
   * Returns user data with issued tokens (success flag added by response handler).
   * `persistent` asks for a sign-in that lasts until it is signed out ("remember me").
   */
  static async handleCallback(
    provider: string,
    profile: OAuthProfile,
    options: { device?: ISignInDevice; persistent?: boolean } = {},
  ): Promise<Omit<IAuthResponse, "success">> {
    const { device, persistent = false } = options;
    // a sign-in waiting for approval keeps the choice until it is made
    const waitingClaims = persistent ? { persistent: true } : {};
    if (!profile.id) {
      throw new Error("OAuth profile missing ID field");
    }

    if (!profile.email) {
      throw new Error(`OAuth provider ${provider} did not return email address`);
    }

    const config = ConfigLibrary.getAuthConfig();
    const adminApprovalRequired = config.adminApprovalRequired;

    // 1. Check if user with this OAuth identity already exists
    const existingAuthMethod = await UserAuthMethod.findOne({
      where: { method: provider, methodIdent: profile.id },
    });

    if (existingAuthMethod) {
      // User already exists with this OAuth provider
      const user = await UserService.getById(existingAuthMethod.userId);
      if (!user) {
        throw new Error("User not found for existing auth method");
      }
      if (user.instanceRole === "DENIED") throw new Error("Account access denied");

      // check if user needs admin approval (role is "NEW")
      if (user.instanceRole === "NEW") {
        const { token: loginToken } = await TokenService.issue(user.id, "LOGIN", undefined, undefined, waitingClaims);
        appLogger.info(`OAuth login for existing pending user ${user.id} via ${provider}`);
        return {
          loginToken,
          user,
          interstitial: "pending-approval",
        };
      }

      // Issue tokens
      const { token: accessToken, refreshToken } = await TokenService.issueLogin(user.id, { device, persistent });

      appLogger.info(`OAuth login for existing user ${user.id} via ${provider}`);

      return {
        token: accessToken,
        refreshToken,
        user,
      };
    }

    if (config.registrationPolicy !== "open") throw new Error("Public registration is disabled on this instance");

    // 2. Check if email already exists in any auth method
    const emailExists = await UserAuthMethod.findOne({
      where: { method: "email", methodIdent: profile.email },
    });

    if (emailExists) {
      // Email is already bound to another account
      throw new Error(
        `This email is already associated with another account. Please log in with that account and link ${provider} from account settings.`,
      );
    }

    // 3. Create new user with this OAuth provider
    appLogger.info(`Creating new user via OAuth provider ${provider} with email ${profile.email}`);

    const newUser = await UserService.createLocalUser(
      profile.email.split("@")[0] || profile.name || "user",
      { instanceRole: adminApprovalRequired ? "NEW" : "USER" },
      {
        method: provider,
        methodIdent: profile.id,
        methodSecret: null,
        methodData: JSON.stringify({
          email: profile.email,
          name: profile.name || null,
          picture: profile.picture || null,
        }),
      },
    );

    // Fetch the user with standard fields
    const userWithFields = await UserService.getById(newUser.id);
    if (!userWithFields) {
      throw new Error("Failed to fetch created user");
    }

    // try to add user to default server if configured
    try {
      await EmailUserAuthService.joinDefaultServer(newUser.id);
    } catch (error) {
      appLogger.error("failed to add OAuth user to default server", error);
      // don't fail signup if server join fails
    }

    // if admin approval required, return pending-approval interstitial
    if (adminApprovalRequired) {
      const { token: loginToken } = await TokenService.issue(newUser.id, "LOGIN", undefined, undefined, waitingClaims);
      appLogger.info(`OAuth registration pending approval for new user ${newUser.id} via ${provider}`);
      return {
        loginToken,
        user: userWithFields,
        interstitial: "pending-approval",
      };
    }

    // Issue tokens
    const { token: accessToken, refreshToken } = await TokenService.issueLogin(newUser.id, { device, persistent });

    appLogger.info(`OAuth registration complete for new user ${newUser.id} via ${provider}`);

    return {
      token: accessToken,
      refreshToken,
      user: userWithFields,
    };
  }
}
