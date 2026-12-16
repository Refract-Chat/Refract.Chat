import { RESTClient } from "../client.js";
import {
  IApiResponse,
  ISoundboardCategoryResponse,
  ISoundboardSoundInput,
  ISoundboardSoundResponse,
  ISoundboardSoundsResponse,
} from "../types/index.js";

/**
 * A server's soundboard: short clips members can play into a voice call.
 *
 * Every member can list the sounds. Adding, changing and removing them needs
 * `manage_soundboard`; playing one is done by the client, on its own track, and
 * needs `use_soundboard` and `speak` in the call's channel.
 */
export class SoundboardEndpoint {
  constructor(private client: RESTClient) {}

  async list(serverId: number): Promise<ISoundboardSoundsResponse> {
    return this.client.get<ISoundboardSoundsResponse>(`/soundboard/server/${serverId}`);
  }

  /**
   * Add an already-uploaded clip. Upload it through the media endpoint first
   * with mediaType `soundboard_sound`.
   */
  async create(
    serverId: number,
    sound: ISoundboardSoundInput & { name: string; mediaId: number; durationMs: number },
  ): Promise<ISoundboardSoundResponse> {
    return this.client.post<ISoundboardSoundResponse>(`/soundboard/server/${serverId}`, sound);
  }

  async update(serverId: number, soundId: number, changes: ISoundboardSoundInput): Promise<ISoundboardSoundResponse> {
    return this.client.patch<ISoundboardSoundResponse>(`/soundboard/server/${serverId}/${soundId}`, changes);
  }

  async remove(serverId: number, soundId: number): Promise<IApiResponse> {
    return this.client.delete<IApiResponse>(`/soundboard/server/${serverId}/${soundId}`);
  }

  async createCategory(serverId: number, name: string): Promise<ISoundboardCategoryResponse> {
    return this.client.post<ISoundboardCategoryResponse>(`/soundboard/server/${serverId}/categories`, { name });
  }

  async updateCategory(serverId: number, categoryId: number, name: string): Promise<ISoundboardCategoryResponse> {
    return this.client.patch<ISoundboardCategoryResponse>(`/soundboard/server/${serverId}/categories/${categoryId}`, {
      name,
    });
  }

  /** Every category id once, in the new order, with one `null` where Uncategorized goes. */
  async reorderCategories(serverId: number, order: (number | null)[]): Promise<IApiResponse> {
    return this.client.put<IApiResponse>(`/soundboard/server/${serverId}/categories/order`, { order });
  }

  /** Removing a category keeps its sounds, moving them to Uncategorized. */
  async removeCategory(serverId: number, categoryId: number): Promise<IApiResponse> {
    return this.client.delete<IApiResponse>(`/soundboard/server/${serverId}/categories/${categoryId}`);
  }
}
