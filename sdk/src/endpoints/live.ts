import { RESTClient } from "../client.js";
import { ILivekitTokenResponse, IChannelLiveResponse } from "../types/index.js";
import type { IVoiceState } from "../voiceState.js";

export class LiveEndpoint {
  constructor(private client: RESTClient) {}

  /** Publish your own AFK indicator while connected to this voice channel. */
  async setAfk(channelId: number, isAfk: boolean): Promise<{ success: boolean }> {
    return this.client.patch(`/livekit/afk/${channelId}`, { isAfk }, { timeout: 10_000 });
  }

  /**
   * Publish your own microphone/deafen indicators for everyone who can see the call. A person who is deafened is
   * shown as muted too; a bot is not, so it can play audio without listening.
   */
  async setVoiceState(
    channelId: number,
    state: IVoiceState & { participantSid?: string },
  ): Promise<IVoiceState & { success: boolean }> {
    return this.client.patch(`/livekit/state/${channelId}`, state, { timeout: 10_000 });
  }

  async moveMember(sourceChannelId: number, channelId: number, userGuid: string): Promise<{ success: boolean }> {
    return this.client.post(`/livekit/move/${channelId}`, { sourceChannelId, userGuid });
  }
  async releaseTemporaryAccess(channelId: number): Promise<{ success: boolean }> {
    return this.client.delete(`/livekit/access/${channelId}`);
  }

  /**
   * A token to join a channel's call. In a conversation with people elsewhere, `host` asks for a
   * new call to be hosted on that instance (one with someone in the conversation); omitted, it is
   * hosted on this instance. A call already running keeps its host.
   */
  async getLivekitToken(channelId: number, options: { host?: string } = {}): Promise<ILivekitTokenResponse> {
    const query = options.host ? `?host=${encodeURIComponent(options.host)}` : "";
    return this.client.get<ILivekitTokenResponse>(`/livekit/token/${channelId}${query}`, { timeout: 30_000 });
  }

  async getChannelLiveData(channelId: number): Promise<IChannelLiveResponse> {
    return this.client.get<IChannelLiveResponse>(`/live/channel/${channelId}`, { timeout: 15_000 });
  }

  async getPrivateLiveData(): Promise<IChannelLiveResponse> {
    return this.client.get<IChannelLiveResponse>(`/live/private`, { timeout: 15_000 });
  }

  async getServerLiveData(serverId: number): Promise<IChannelLiveResponse> {
    return this.client.get<IChannelLiveResponse>(`/live/server/${serverId}`, { timeout: 15_000 });
  }

  /** calls running in every server the user is in, each channel carrying its serverId */
  async getServersLiveData(): Promise<IChannelLiveResponse> {
    return this.client.get<IChannelLiveResponse>(`/live/servers`, { timeout: 15_000 });
  }
}
