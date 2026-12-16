import { RESTClient } from "../client.js";
import {
  IChannelNotificationSettingResponse,
  INotificationSettingsResponse,
  IServerNotificationSettingResponse,
  NotificationLevel,
  IApiResponse,
  IPushDeviceRegistration,
  IPushDeviceResponse,
  IPushDevicesResponse,
  IPushDeviceTestResponse,
  IPushDeviceUpdate,
} from "../types/index.js";

interface IMuteUpdate {
  muted?: boolean;
  /**
   * With `muted: true`, how long the mute lasts. Omitted or null mutes until it
   * is turned off. The server works out when it ends, so a device with a wrong
   * clock cannot cut a mute short.
   */
  muteDurationSeconds?: number | null;
}

export interface IServerNotificationUpdate extends IMuteUpdate {
  level?: NotificationLevel;
  suppressEveryone?: boolean;
  suppressRoles?: boolean;
}

export interface IChannelNotificationUpdate extends IMuteUpdate {
  /** null goes back to the server's level */
  level?: NotificationLevel | null;
}

export class NotificationEndpoint {
  constructor(private client: RESTClient) {}

  /** Register this installation, replacing its previous token or account binding. */
  async registerDevice(registration: IPushDeviceRegistration): Promise<IPushDeviceResponse> {
    return this.client.post<IPushDeviceResponse>("/notifications/devices", registration, { timeout: 10000 });
  }

  async getDevices(): Promise<IPushDevicesResponse> {
    return this.client.get<IPushDevicesResponse>("/notifications/devices", { timeout: 10000 });
  }

  /** Idempotent and scoped to the authenticated owner. A phone still signed in registers again when it is next opened. */
  async unregisterDevice(deviceId: string): Promise<IApiResponse> {
    return this.client.delete<IApiResponse>(`/notifications/devices/${encodeURIComponent(deviceId)}`, {
      timeout: 10000,
    });
  }

  /** Switch a device's pushes off or on. Off survives the phone registering again. */
  async updateDevice(deviceId: string, changes: IPushDeviceUpdate): Promise<IPushDeviceResponse> {
    return this.client.patch<IPushDeviceResponse>(`/notifications/devices/${encodeURIComponent(deviceId)}`, changes, {
      timeout: 10000,
    });
  }

  /** Send the device a test notification through the relay. */
  async testDevice(deviceId: string): Promise<IPushDeviceTestResponse> {
    return this.client.post<IPushDeviceTestResponse>(
      `/notifications/devices/${encodeURIComponent(deviceId)}/test`,
      {},
      { timeout: 20000 },
    );
  }

  /** Sign out the phone's whole sign-in, as for a lost phone. It stops getting pushes at once. */
  async signOutDevice(deviceId: string): Promise<IApiResponse> {
    return this.client.post<IApiResponse>(
      `/notifications/devices/${encodeURIComponent(deviceId)}/sign-out`,
      {},
      { timeout: 10000 },
    );
  }

  /** every server and channel notification setting away from its default */
  async getSettings(): Promise<INotificationSettingsResponse> {
    return this.client.get<INotificationSettingsResponse>("/notifications");
  }

  async updateServerSetting(
    serverId: number,
    changes: IServerNotificationUpdate,
  ): Promise<IServerNotificationSettingResponse> {
    return this.client.patch<IServerNotificationSettingResponse>(`/notifications/server/${serverId}`, changes);
  }

  async updateChannelSetting(
    channelId: number,
    changes: IChannelNotificationUpdate,
  ): Promise<IChannelNotificationSettingResponse> {
    return this.client.patch<IChannelNotificationSettingResponse>(`/notifications/channel/${channelId}`, changes);
  }
}
