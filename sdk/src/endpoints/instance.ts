import { RESTClient } from "../client.js";
import type { AxiosRequestConfig } from "axios";
import { IInstanceDetailsResponse } from "../types/instance.js";
import type { BeamLocation, BeamWeather } from "../types/beam.js";

export class InstanceEndpoint {
  constructor(private client: RESTClient) {}

  async getBeamWeather(
    locationId?: number,
    config?: AxiosRequestConfig,
  ): Promise<{ success: boolean; weather: BeamWeather | null }> {
    return this.client.get("/instance/beam-weather", {
      timeout: 10_000,
      ...config,
      params: { ...config?.params, ...(locationId ? { locationId } : {}) },
    });
  }

  async searchBeamLocations(
    countryCode: string,
    name: string,
    config?: AxiosRequestConfig,
  ): Promise<{ success: boolean; locations: BeamLocation[] }> {
    return this.client.get("/instance/beam-locations", {
      timeout: 10_000,
      ...config,
      params: { ...config?.params, countryCode, name },
    });
  }

  /**
   * get local instance details (public, unauthenticated)
   * returns only the home instance this server represents
   */
  async getLocalDetails(): Promise<IInstanceDetailsResponse> {
    return this.client.get<IInstanceDetailsResponse>(`/instance`, { timeout: 2500 });
  }

  // /**
  //  * get remote instance details by guid (authenticated only)
  //  * for federation: get details about other connected instances
  //  */
  // async getRemoteDetails(guid: string): Promise<IInstanceDetailsResponse> {
  //   try {
  //     const data = await this.client.get<IInstanceDetailsResponse>(`/instance/${guid}`);
  //     return data;
  //   } catch (error) {
  //     throw new Error("failed to fetch remote instance details");
  //   }
  // }
}
