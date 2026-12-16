import {
  IAnalyticsDashboardResponse,
  IAnalyticsPreferencesResponse,
  IAnalyticsSettingsResponse,
} from "@refract-chat/sdk";
import AnalyticsService, { AnalyticsValidationError } from "../services/analytics";
import { sendError, sendSuccess } from "../lib/responseHelper";

const handleError = (error: any, response: any, next: any) => {
  if (error instanceof AnalyticsValidationError) return sendError(response, "invalid_parameters", error.message);
  if (
    /no such table|doesn't exist|does not exist/i.test(error?.message ?? "") &&
    /Analytics/.test(error?.message ?? "")
  )
    return sendError(
      response,
      "internal_server_error",
      "Analytics needs the latest database migration. Run the backend migrations and restart the backend.",
      503,
    );
  next(error);
};
export default class AnalyticsController {
  static getDashboard = async (request, response, next) => {
    response.set("Cache-Control", "no-store");
    try {
      return sendSuccess<IAnalyticsDashboardResponse>(response, {
        dashboard: await AnalyticsService.getDashboard(request.user.id, request.query),
      });
    } catch (error) {
      return handleError(error, response, next);
    }
  };
  static updateSettings = async (request, response, next) => {
    response.set("Cache-Control", "no-store");
    try {
      return sendSuccess<IAnalyticsSettingsResponse>(response, {
        settings: await AnalyticsService.updateSettings(request.body),
      });
    } catch (error) {
      return handleError(error, response, next);
    }
  };
  static updatePreferences = async (request, response, next) => {
    response.set("Cache-Control", "no-store");
    try {
      return sendSuccess<IAnalyticsPreferencesResponse>(response, {
        preferences: await AnalyticsService.updatePreferences(request.user.id, request.body),
      });
    } catch (error) {
      return handleError(error, response, next);
    }
  };
}
