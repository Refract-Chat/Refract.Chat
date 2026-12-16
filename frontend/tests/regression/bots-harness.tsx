import { useState } from "react";
import { createRoot } from "react-dom/client";
import { Toaster } from "sonner";
import { ServerBotsTab } from "../../src/components/bots/ServerBotsTab.tsx?botRegression";
import { switchBotServer, useFixtureData } from "./bots-contexts";
import "./styles.css";

function Harness() {
  const [open, setOpen] = useState(true);
  const { currentServer } = useFixtureData();
  // `?openBot=<user id>` opens the tab at that bot, as its right-click menu does
  const [openBotUserId, setOpenBotUserId] = useState(() =>
    Number(new URLSearchParams(location.search).get("openBot") ?? 0),
  );
  return (
    <main className="p-6" style={{ maxWidth: 720, marginInline: "auto" }}>
      <div className="flex gap-4 pb-5">
        <button onClick={() => setOpen(!open)}>{open ? "Close settings" : "Open settings"}</button>
        <button onClick={switchBotServer}>Switch server</button>
      </div>
      {open && (
        <ServerBotsTab
          key={currentServer.id}
          openBot={openBotUserId ? { serverId: currentServer.id, userId: openBotUserId } : null}
          onOpenBotHandled={() => setOpenBotUserId(0)}
        />
      )}
      <Toaster />
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Harness />);
