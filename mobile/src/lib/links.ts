import { Linking } from "react-native";

/** Let the OS choose the browser or the installed app that handles this URL. */
export async function openExternalUrl(href: string): Promise<void> {
  const url = new URL(href);
  if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) {
    throw new Error("This link isn't a web address.");
  }
  // Calling openURL directly also avoids Android package-query restrictions
  // on canOpenURL. No in-app browser intercepts universal/app links.
  await Linking.openURL(url.href);
}
