import express from "express";

import { ensureRateLimit } from "../../../middleware/rateLimit";
import { authorizeJwt } from "../../../middleware/authorize";

import EmailAuthController from "../../../controllers/auth/email";
import { isDevelopment } from "../../../lib/const";

export const userEmailRouter = express.Router();

// no global limiter here; routes get tuned limits individually

/// middleware used by espress to randomly add a small wait before processing the resut
function doRandomSleep(maxWaitMs: number = 1000): express.RequestHandler {
  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (isDevelopment()) return next(); // skip wait in tests to speed them up
    // wait randomly for fun - between 1 and 4 seconds to mitigate brute force/email enumeration attacks
    setTimeout(() => next(), Math.random() * maxWaitMs);
  };
}

// core auth actions get the standard `auth` limit
userEmailRouter.post("/login", ensureRateLimit({ type: "auth" }), doRandomSleep(), EmailAuthController.postLogin);
userEmailRouter.post("/register", ensureRateLimit({ type: "auth" }), doRandomSleep(), EmailAuthController.postRegister);

userEmailRouter.post(
  "/refresh",
  ensureRateLimit({ type: "authRefresh" }),
  doRandomSleep(),
  EmailAuthController.postRefreshToken,
);

userEmailRouter.post(
  "/password",
  authorizeJwt(),
  ensureRateLimit({ type: "auth" }),
  EmailAuthController.postChangePassword,
);

// check login status using LOGIN token
userEmailRouter.post("/check", ensureRateLimit({ type: "authStatus" }), EmailAuthController.postCheckLoginStatus);

///
/// Password Reset

// request password reset
userEmailRouter.post(
  "/reset/request",
  ensureRateLimit({ type: "passwordReset" }),
  doRandomSleep(),
  EmailAuthController.postResetRequest,
);

// do the actual reset with a token
userEmailRouter.post(
  "/reset/complete",
  ensureRateLimit({ type: "passwordReset" }),
  doRandomSleep(),
  EmailAuthController.postResetComplete,
);

// authenticated endpoint for blocking resets
userEmailRouter.post(
  "/reset/block",
  authorizeJwt(),
  ensureRateLimit({ type: "auth" }),
  EmailAuthController.postResetBlock,
);

///
/// Email Verify

// resends are paced per account by the controller (one per 2 minutes, from the last VALIDATION
// token); this IP limit only stops one address from cycling through many accounts. The tighter
// `passwordReset` limit would lock a user out for an hour after a few clicks.
userEmailRouter.post(
  "/verify/request",
  ensureRateLimit({ type: "emailVerification" }),
  authorizeJwt({ allowLogin: true }),
  EmailAuthController.postVerifyEmailRequest,
);

// complete email verification; the link's token is unguessable, so this only needs the
// same allowance as a resend (a user may click an old link before the newest one)
userEmailRouter.post(
  "/verify/complete",
  ensureRateLimit({ type: "emailVerification" }),
  doRandomSleep(),
  EmailAuthController.postVerifyEmailComplete,
);

///
/// Change Email

// authenticated change details

// request email change. Checks the password, so it takes the `auth` limit rather than the
// password-reset one, which would lock a user out for an hour after a few attempts
userEmailRouter.post(
  "/change/request",
  authorizeJwt(),
  ensureRateLimit({ type: "auth" }),
  EmailAuthController.postRequestEmailChange,
);

// complete email change: the link's token is the proof
userEmailRouter.post(
  "/change/complete",
  ensureRateLimit({ type: "emailVerification" }),
  doRandomSleep(),
  EmailAuthController.postCompleteEmailChange,
);

///
/// Add Email (accounts that sign in only with OAuth providers)

// request: checks there is no email sign-in yet, then sends the link
userEmailRouter.post(
  "/add",
  authorizeJwt(),
  ensureRateLimit({ type: "auth" }),
  EmailAuthController.postRequestEmailAdd,
);

// complete from the emailed link
userEmailRouter.post(
  "/add/complete",
  ensureRateLimit({ type: "emailVerification" }),
  doRandomSleep(),
  EmailAuthController.postCompleteEmailAdd,
);
