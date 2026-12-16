import { Request } from "express";

/**
 * custom properties attached to express request object via middleware
 */
declare global {
  namespace Express {
    interface Request {
      /** user agent string extracted from headers (set by trustProxyMiddleware) */
      userAgent?: string;

      /** normalized client ip address (set by trustProxyMiddleware) */
      clientIp?: string;

      /** authenticated user object (set by authorizeJwt middleware) */
      user?: {
        id: number;
        username: string;
        instanceRole?: string;
        [key: string]: any;
      };

      /** authenticated user's auth methods (set by authorizeJwt middleware) */
      methods?: any[];

      /** decoded jwt payload (set by authorizeJwt middleware) */
      auth?: any;

      /** server membership details (set by requireServerMembership middleware) */
      serverMembership?: any;

      /** user's server-level permissions bitmask (set by permission middleware) */
      userServerPermissions?: bigint;

      /** channel object (set by permission middleware) */
      channel?: any;

      /** user's channel-level permissions bitmask (set by permission middleware) */
      userChannelPermissions?: bigint;

      /** message object (set by permission middleware) */
      message?: any;

      /**
       * a verified request from another instance (set by federationAuth): the
       * Instance row, the copy of the user it was made for, if any, and
       * whether it is trusted: false while the instance or the key it signed
       * with waits for an admin, when only its events are taken, to hold
       */
      federation?: {
        instance: any;
        actorUser: any | null;
        trusted: boolean;
      };
    }
  }
}
