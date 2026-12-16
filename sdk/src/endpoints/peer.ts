import { RESTClient } from "../client.js";
import { IPeerSettingResponse, IPeerSettingsResponse, IUserStatus } from "../types/index.js";

export interface IPeerSettingUpdate {
  /** null clears the mask, omitted leaves it alone */
  maskedStatus?: IUserStatus | null;
  isMuted?: boolean;
  /** mute manual soundboard clips without muting their entrance sound */
  soundboardMuted?: boolean;
  /** null restores the default volume, omitted leaves it alone */
  volumePercent?: number | null;
  /** their volume from the mobile app; null restores the default, omitted leaves it alone */
  mobileVolumePercent?: number | null;
  /** a private note about them; null or empty clears it, omitted leaves it alone */
  note?: string | null;
  /** the whole set of private labels; null or empty clears them, omitted leaves them alone */
  tags?: string[] | null;
}

export class PeerEndpoint {
  constructor(private client: RESTClient) {}

  /** every per-user setting the current user holds */
  async getPeerSettings(): Promise<IPeerSettingsResponse> {
    return this.client.get<IPeerSettingsResponse>("/peer");
  }

  async updatePeerSetting(peerId: number, changes: IPeerSettingUpdate): Promise<IPeerSettingResponse> {
    return this.client.patch<IPeerSettingResponse>(`/peer/${peerId}`, changes);
  }

  /** restore every setting about this peer to its default */
  async clearPeerSetting(peerId: number): Promise<IPeerSettingResponse> {
    return this.client.delete<IPeerSettingResponse>(`/peer/${peerId}`);
  }
}
