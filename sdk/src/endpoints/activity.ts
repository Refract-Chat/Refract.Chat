import { RESTClient } from "../client.js";
import {
  IActivitiesResponse,
  IChannelActivitiesResponse,
  IActivityInput,
  IActivityResponse,
  IActivitySessionResponse,
  IApiResponse,
  IPackagedActivitiesResponse,
} from "../types/index.js";

/**
 * Activities: the instance's catalog of web apps a call can open together,
 * and the one open in a call.
 *
 * Everyone signed in can list the catalog; instance admins add, change and
 * remove its entries, and see the activities packaged with Refract. Starting, joining and leaving are for people in the
 * call; ending one is for whoever started it, or someone who may move
 * members in that channel.
 */
export class ActivityEndpoint {
  constructor(private client: RESTClient) {}

  /**
   * The catalog. With `channelId`, the one a call in that channel opens from:
   * this instance's, or for a channel of a server on another instance, that
   * instance's, whose activity ids `start` then takes.
   */
  async list(channelId?: number): Promise<IChannelActivitiesResponse> {
    return this.client.get<IChannelActivitiesResponse>(
      channelId === undefined ? "/activity" : `/activity?channelId=${channelId}`,
    );
  }

  /** the activities packaged with Refract that this instance serves; install one with create() and its url */
  async packaged(): Promise<IPackagedActivitiesResponse> {
    return this.client.get<IPackagedActivitiesResponse>("/activity/packaged");
  }

  async create(activity: IActivityInput): Promise<IActivityResponse> {
    return this.client.post<IActivityResponse>("/activity", activity);
  }

  async update(activityId: number, changes: Partial<IActivityInput>): Promise<IActivityResponse> {
    return this.client.patch<IActivityResponse>(`/activity/${activityId}`, changes);
  }

  async remove(activityId: number): Promise<IApiResponse> {
    return this.client.delete<IApiResponse>(`/activity/${activityId}`);
  }

  /**
   * after its page changed (a push to its GitHub Pages repository, say): every
   * copy open in a call loads it again, and everyone gets the latest files past
   * their caches. Instance admins only.
   */
  async refresh(activityId: number): Promise<IActivityResponse> {
    return this.client.post<IActivityResponse>(`/activity/${activityId}/refresh`);
  }

  /** what is open in a call's channel, if anything */
  async getSession(channelId: number): Promise<IActivitySessionResponse> {
    return this.client.get<IActivitySessionResponse>(`/activity/channel/${channelId}`);
  }

  /** open an activity in the call you are in, replacing any open one you may end; you join it */
  async start(channelId: number, activityId: number): Promise<IActivitySessionResponse> {
    return this.client.post<IActivitySessionResponse>(`/activity/channel/${channelId}`, { activityId });
  }

  async end(channelId: number): Promise<IActivitySessionResponse> {
    return this.client.delete<IActivitySessionResponse>(`/activity/channel/${channelId}`);
  }

  async join(channelId: number): Promise<IActivitySessionResponse> {
    return this.client.post<IActivitySessionResponse>(`/activity/channel/${channelId}/join`);
  }

  /** close it for yourself; it ends when the last person leaves */
  async leave(channelId: number): Promise<IActivitySessionResponse> {
    return this.client.post<IActivitySessionResponse>(`/activity/channel/${channelId}/leave`);
  }
}
