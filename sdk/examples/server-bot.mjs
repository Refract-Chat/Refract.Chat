import { ApiService, SocketEventType, SocketManager } from "@refract-chat/sdk";

const instanceUrl = process.env.REFRACT_URL;
const botToken = process.env.REFRACT_BOT_TOKEN;
const serverId = Number(process.env.REFRACT_SERVER_ID);
const channelId = Number(process.env.REFRACT_CHANNEL_ID);

const startupMessage = "I am!";

async function main() {
  try {
    if (!instanceUrl || !botToken || !serverId || !channelId) {
      throw new Error("REFRACT_URL, REFRACT_BOT_TOKEN, REFRACT_SERVER_ID, and REFRACT_CHANNEL_ID are required");
    }
    console.log("[done] validate configuration");

    // authenticate the sdk client.
    const api = new ApiService();
    api.setBaseURL(`${instanceUrl}/api/v1`);
    api.setToken(botToken);
    console.log("[done] configure api client");

    const { user: botUser } = await api.auth.getCurrentUser();
    console.log("[done] fetch bot user");
    console.log(`Authenticated as @${botUser.username} (${botUser.id})`);

    // confirm that the bot can access the configured text channel.
    const { channels } = await api.server.getServerChannels(serverId);
    console.log("[done] fetch server channels");
    const channel = channels.find((candidate) => candidate.id === channelId && candidate.type === "SERVER_TEXT");
    if (!channel) {
      throw new Error(`Channel ${channelId} is not a visible text channel in server ${serverId}`);
    }
    console.log(`[done] validate text channel ${channelId}`);

    // send a message using the same sdk endpoint as a regular client.
    await api.message.sendMessage({
      channelId,
      content: startupMessage,
      mediaIds: [],
    });
    console.log("[done] send startup message");

    // connect to real-time events after the initial api request succeeds.
    const socket = new SocketManager();
    socket.on(SocketEventType.CHANNEL_MESSAGE_ADDED, async ({ message }) => {
      if (message.createdBy === botUser.id || !message.mentionDirectUserIds?.includes(botUser.id)) {
        return;
      }

      try {
        await api.message.addReaction(message.channelId, message.id, { emoji: "👋" });
        console.log(`[done] react to mention ${message.id}`);

        await api.message.sendMessage({
          channelId: message.channelId,
          content: "Hey! Thanks for the mention.",
          mediaIds: [],
          replyToMessageId: message.id,
        });
        console.log(`[done] reply to mention ${message.id}`);
      } catch (error) {
        console.error(`Failed to respond to mention ${message.id}`, error);
      }
    });
    socket.on("connect_error", () => {
      console.error("Could not connect to the Refract.Chat socket");
    });
    console.log("[done] configure socket listeners");
    socket.ensureConnected(instanceUrl, botToken);
    console.log("[done] connect socket requested");

    // close both clients when the process is stopped.
    const stop = () => {
      socket.disconnect();
      api.clearToken();
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}

await main();
