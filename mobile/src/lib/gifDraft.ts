import { isGifProvider, type GifProvider, type IGifResult, type IGifSettings } from "@refract-chat/sdk";

/** Only offer sources enabled by this instance, including older single-source instances. */
export function gifProviders(settings: IGifSettings | null | undefined): GifProvider[] {
  if (!settings?.enabled) return [];
  const providers = settings.providers ?? (settings.provider ? [settings.provider] : []);
  return [...new Set(providers.filter(isGifProvider))];
}

/** Keep the typed draft intact while adding the GIF previews selected alongside it. */
export function appendDraftGifs(text: string, gifs: readonly Pick<IGifResult, "token">[]): string {
  if (gifs.length === 0) return text;
  const separator = text.length > 0 && !/\s$/.test(text) ? " " : "";
  return text + separator + gifs.map((gif) => gif.token).join(" ");
}
