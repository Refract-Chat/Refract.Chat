import axios, { AxiosError, AxiosInstance, AxiosRequestConfig } from "axios";

import { CLIENT_KIND_HEADER, ClientKind, type IClientKind } from "./types/const.js";
import { toApiErrorResponse } from "./types/errors.js";

type SessionRequestConfig = AxiosRequestConfig & {
  usedSessionToken?: boolean;
  retriedSession?: boolean;
  sessionGeneration?: number;
};

// what a session that stopped being accepted answers with, not a refused password or the like
const SESSION_FAILURE_CODES = new Set(["unauthorized", "invalid_token"]);

// base for calling the api with axios, including auth token management
export class RESTClient {
  private client: AxiosInstance;
  private token: string | null = null;
  private sessionGeneration = 0;
  private unauthorizedHandler: (() => Promise<string | null>) | null = null;

  constructor(baseURL: string = "/api/v1") {
    this.client = axios.create({
      baseURL,
      headers: {
        "Content-Type": "application/json",
      },
    });

    // automatically attach token to requests when available, unless the caller supplied its own
    this.client.interceptors.request.use(
      (config) => {
        if (this.token && config.headers && !config.headers.Authorization) {
          config.headers.Authorization = `Bearer ${this.token}`;
          (config as SessionRequestConfig).usedSessionToken = true;
          (config as SessionRequestConfig).sessionGeneration = this.sessionGeneration;
        }
        return config;
      },
      (error) => {
        throw error;
      },
      // Bind credentials before an account switch can run in the next microtask.
      { synchronous: true },
    );

    this.client.interceptors.response.use(
      (response) => response,
      async (error: AxiosError) => {
        const apiError = toApiErrorResponse(error);
        const config = error.config as (SessionRequestConfig & { headers: Record<string, unknown> }) | undefined;
        // /auth/ answers about credentials rather than this session, and includes the refresh itself
        if (
          this.unauthorizedHandler &&
          config?.usedSessionToken &&
          config.sessionGeneration === this.sessionGeneration &&
          !config.retriedSession &&
          !config.url?.startsWith("/auth/") &&
          SESSION_FAILURE_CODES.has(apiError.code)
        ) {
          // renewed while this request was out (several are often refused together): repeat it with
          // that token, not a renewal each
          const renewed = this.token && config.headers.Authorization !== `Bearer ${this.token}`;
          const token = renewed ? this.token : await this.unauthorizedHandler();
          if (token && config.sessionGeneration === this.sessionGeneration) {
            config.retriedSession = true;
            config.headers.Authorization = `Bearer ${token}`;
            return this.client.request(config);
          }
        }
        return Promise.reject(apiError);
      },
    );
  }

  /**
   * asked for a new session token when a request's token is refused; the
   * request is repeated once with what it returns, and fails as it was on null
   */
  setUnauthorizedHandler(handler: (() => Promise<string | null>) | null): void {
    this.unauthorizedHandler = handler;
  }

  /**
   * set authentication token for subsequent requests
   */
  setToken(token: string | null): void {
    this.token = token;
  }

  /**
   * say which of Refract's apps is making the requests. Only the mobile app
   * says anything: the instance takes a request that doesn't for the desktop
   * kind, which a browser is too.
   */
  setClientKind(kind: IClientKind): void {
    if (kind === ClientKind.MOBILE) this.client.defaults.headers.common[CLIENT_KIND_HEADER] = kind;
    else delete this.client.defaults.headers.common[CLIENT_KIND_HEADER];
  }

  /**
   * clear authentication token
   */
  clearToken(): void {
    this.sessionGeneration++;
    this.token = null;
  }

  /**
   * set base url for api requests (for dynamic server configuration)
   */
  setBaseURL(baseURL: string): void {
    if (baseURL !== this.client.defaults.baseURL) this.sessionGeneration++;
    this.client.defaults.baseURL = baseURL;
  }

  /**
   * get current base url
   */
  getBaseURL(): string {
    return this.client.defaults.baseURL || "/api/v1";
  }

  /**
   * generic get request
   */
  async get<T = any>(url: string, config?: AxiosRequestConfig): Promise<T> {
    const response = await this.client.get<T>(url, config);
    return response.data;
  }

  /**
   * generic post request
   */
  async post<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<T> {
    const response = await this.client.post<T>(url, data, config);
    return response.data;
  }

  /**
   * generic put request
   */
  async put<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<T> {
    const response = await this.client.put<T>(url, data, config);
    return response.data;
  }

  /**
   * generic patch request
   */
  async patch<T = any>(url: string, data?: any, config?: AxiosRequestConfig): Promise<T> {
    const response = await this.client.patch<T>(url, data, config);
    return response.data;
  }

  /**
   * generic delete request
   */
  async delete<T = any>(url: string, config?: AxiosRequestConfig): Promise<T> {
    const response = await this.client.delete<T>(url, config);
    return response.data;
  }
}
