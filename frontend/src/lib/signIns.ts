import { ClientKind, type ISignIn } from "@refract-chat/sdk";

/**
 * A short name for the device a sign-in was made on, from what the server recorded: the
 * client kind the app sent, and the browser's user agent. Sign-ins made before this was
 * recorded have neither, so they read as an unknown device rather than a guess.
 */
export function describeSignIn(signIn: Pick<ISignIn, "clientKind" | "userAgent">): string {
  if (signIn.clientKind === ClientKind.MOBILE) return "Mobile app";

  const agent = signIn.userAgent ?? "";
  if (!agent) return "Unknown device";

  const system = /Windows/.test(agent)
    ? "Windows"
    : /iPhone|iPad|iPod/.test(agent)
      ? "iOS"
      : /Android/.test(agent)
        ? "Android"
        : /Macintosh|Mac OS X/.test(agent)
          ? "macOS"
          : /Linux/.test(agent)
            ? "Linux"
            : null;

  // the desktop app is Electron, which identifies itself in its user agent
  if (/Electron\//.test(agent)) return system ? `Desktop app on ${system}` : "Desktop app";

  const browser = /Edg\//.test(agent)
    ? "Edge"
    : /OPR\//.test(agent)
      ? "Opera"
      : /Firefox\//.test(agent)
        ? "Firefox"
        : /Chrome\//.test(agent)
          ? "Chrome"
          : /Safari\//.test(agent)
            ? "Safari"
            : "Browser";
  return system ? `${browser} on ${system}` : browser;
}
