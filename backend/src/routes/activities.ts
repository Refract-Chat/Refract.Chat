import express, { Application } from "express";

import { requestLogger } from "../middleware/logging";
import { PACKAGED_ACTIVITIES_DIR } from "../services/activity";

/**
 * The activities packaged with Refract, at /activities/<id>/, and the page
 * side of the activity API they import, /activities/refract-activity.js.
 *
 * They are on the app's own site, so the app frames them without
 * allow-same-origin: an opaque origin, with no storage and none of the app's
 * rights. They get none of the app's headers either, as they must be
 * framed, and their files are open to every origin, as an opaque page loads
 * its module scripts in CORS mode. Their own sandbox policy stands in for the
 * frame's, so a visit on its own is an opaque origin too.
 *
 * They are never cached, and have no ETag or Last-Modified to revalidate
 * with: a 304 keeps the cached copy's X-Frame-Options, so a copy once cached
 * with the app's headers would stay unframeable. Without validators, a
 * client holding such a copy gets the page whole, which replaces it.
 */
export const packagedActivitiesRouter = express.Router();

// mounted before the app's own logging, so logged here: a page reloading in a loop shows up
packagedActivitiesRouter.use(requestLogger);

packagedActivitiesRouter.use((request, response, next) => {
  response.set({
    "Access-Control-Allow-Origin": "*",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    // the frame's sandbox (activities.ts in the frontend), for a page opened on its own: no storage, no app origin
    "Content-Security-Policy": "sandbox allow-scripts allow-forms allow-pointer-lock allow-popups",
    "Cache-Control": "no-store",
  });
  next();
});
packagedActivitiesRouter.use(
  express.static(PACKAGED_ACTIVITIES_DIR, { etag: false, lastModified: false, cacheControl: false }),
);
// a missing file is a plain 404, rather than the app's error handler
packagedActivitiesRouter.use((request, response) => response.sendStatus(404));

/** mount before the app's security headers, which would stop these pages being framed */
export function mountPackagedActivities(app: Application) {
  app.use("/activities", packagedActivitiesRouter);
}
