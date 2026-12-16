import express from "express";

import InstanceController from "../../controllers/instance";
import { authorizeJwt } from "../../middleware/authorize";
import { ensureRateLimit } from "../../middleware/rateLimit";
import { beamLocationService, beamWeatherService } from "../../services/beamWeather";

export const instanceRouter = express.Router();

// get local instance details - public endpoint, no authentication needed
instanceRouter.get("/", InstanceController.getLocalDetails);

instanceRouter.get(
  "/beam-locations",
  authorizeJwt(),
  ensureRateLimit({ windowMs: 60_000, max: 20 }),
  async (request, response) => {
    const { countryCode, name } = request.query;
    if (
      typeof countryCode !== "string" ||
      !/^[A-Z]{2}$/.test(countryCode) ||
      typeof name !== "string" ||
      name.trim().length < 2 ||
      name.length > 100
    ) {
      response.status(400).json({
        success: false,
        error: {
          code: "invalid_location_search",
          message: "Choose a country and enter at least two city characters.",
        },
      });
      return;
    }
    response.set("Cache-Control", "no-store");
    const locations = await beamLocationService.search(countryCode, name);
    if (locations === null) {
      response.status(502).json({
        success: false,
        error: { code: "location_provider_unavailable", message: "City search is temporarily unavailable." },
      });
      return;
    }
    response.json({ success: true, locations });
  },
);

instanceRouter.get("/beam-weather", authorizeJwt(), ensureRateLimit({ type: "read" }), async (request, response) => {
  const rawId = request.query.locationId;
  const locationId = rawId === undefined ? 0 : Number(rawId);
  if (!Number.isSafeInteger(locationId) || locationId < 0 || (rawId !== undefined && String(locationId) !== rawId)) {
    response.status(400).json({ success: false, error: { code: "invalid_location", message: "Choose a valid city." } });
    return;
  }
  response.set("Cache-Control", "no-store");
  response.json({ success: true, weather: await beamWeatherService.get(locationId) });
});

// get remote instance details by guid - requires authentication
// instanceRouter.get("/:guid", authorizeJwt(), InstanceController.getRemoteDetails);
