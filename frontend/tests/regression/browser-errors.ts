import type { BrowserContext, Page, Request, WebError, WebSocket } from "@playwright/test";

type BrowserFailure = {
  url: string;
  message: string;
  stack?: string;
  reload?: { path?: string; triggeredBy?: string };
  request?: { resourceType: string; errorText: string };
};

/** Keep errors across navigation: a reload must not erase a broken document. */
export function watchBrowserErrors(context: BrowserContext, baseURL?: string) {
  const errors: BrowserFailure[] = [];
  const server = baseURL ? new URL(baseURL) : null;
  const socketHandlers = new Map<WebSocket, (event: { payload: string | Buffer }) => void>();
  const watchSocket = (page: Page, socket: WebSocket) => {
    const address = new URL(socket.url());
    if (
      !server ||
      address.host !== server.host ||
      address.protocol !== (server.protocol === "https:" ? "wss:" : "ws:") ||
      address.pathname !== server.pathname ||
      !address.searchParams.has("token")
    )
      return;
    let connected = false;
    const onFrame = ({ payload }: { payload: string | Buffer }) => {
      let message: any;
      try {
        message = JSON.parse(payload.toString());
      } catch {
        return;
      }
      if (message?.type === "connected") connected = true;
      if (!connected || message?.type !== "full-reload") return;
      const path = typeof message.path === "string" ? message.path : undefined;
      const triggeredBy = typeof message.triggeredBy === "string" ? message.triggeredBy : undefined;
      errors.push({
        url: page.url(),
        message: `Vite requested a full page reload: path=${path ?? "*"}; triggeredBy=${triggeredBy ?? "unspecified"}`,
        reload: { path, triggeredBy },
      });
    };
    socketHandlers.set(socket, onFrame);
    socket.on("framereceived", onFrame);
  };
  const onError = (event: WebError) => {
    const error = event.error();
    errors.push({ url: event.page()?.url() ?? "<unknown page>", message: error.message, stack: error.stack });
  };
  const onRequestFailed = (request: Request) => {
    const resourceType = request.resourceType();
    if (!server || (resourceType !== "script" && resourceType !== "stylesheet")) return;
    const address = new URL(request.url());
    if (address.protocol !== server.protocol || address.host !== server.host) return;
    const errorText = request.failure()?.errorText ?? "Unknown network failure";
    // Navigation can cancel the previous document's outstanding imports. Audio
    // worklet load errors are handled by the application's audio fallback.
    if (errorText === "net::ERR_ABORTED" || errorText === "NS_BINDING_ABORTED") return;
    if (request.headers()["sec-fetch-dest"] === "audioworklet") return;
    errors.push({
      url: request.url(),
      message: `Browser ${resourceType} request failed: ${errorText}`,
      request: { resourceType, errorText },
    });
  };
  const crashHandlers = new Map<Page, () => void>();
  const pageSocketHandlers = new Map<Page, (socket: WebSocket) => void>();
  const watchPage = (page: Page) => {
    const onCrash = () => errors.push({ url: page.url(), message: "Browser page crashed" });
    crashHandlers.set(page, onCrash);
    page.on("crash", onCrash);
    const onSocket = (socket: WebSocket) => watchSocket(page, socket);
    pageSocketHandlers.set(page, onSocket);
    page.on("websocket", onSocket);
  };
  context.on("weberror", onError);
  context.on("requestfailed", onRequestFailed);
  context.on("page", watchPage);
  context.pages().forEach(watchPage);

  return {
    errors,
    assertClean() {
      if (errors.length === 0) return;
      throw new Error(
        `Unhandled browser failures (${errors.length}):\n` +
          errors.map(({ url, message, stack }) => `${url}\n${stack ?? message}`).join("\n\n"),
      );
    },
    dispose() {
      context.off("weberror", onError);
      context.off("requestfailed", onRequestFailed);
      context.off("page", watchPage);
      for (const [page, onCrash] of crashHandlers) page.off("crash", onCrash);
      for (const [page, onSocket] of pageSocketHandlers) page.off("websocket", onSocket);
      for (const [socket, onFrame] of socketHandlers) socket.off("framereceived", onFrame);
      crashHandlers.clear();
      pageSocketHandlers.clear();
      socketHandlers.clear();
    },
  };
}
