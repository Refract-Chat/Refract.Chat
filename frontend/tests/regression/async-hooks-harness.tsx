import { useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { api, SocketEventType, type ISearchMessagesResponse } from "@refract-chat/sdk";
import { useMessageSearch } from "../../src/hooks/useMessageSearch";
import { useServerSoundboard } from "../../src/hooks/useServerSoundboard";
import { DataStoresBridge } from "../../src/components/DataStoresBridge";
import { deliver, user } from "./contexts";

const searches: any[] = [];
const soundRequests: any[] = [];
// Both hooks subscribe directly to these promises. Let their continuations run,
// then commit React's pending work before an unchanged-state assertion can pass.
async function completeRequest(complete: () => void) {
  complete();
  await Promise.resolve();
  flushSync(() => control.render());
}
const control: any = {
  searches,
  soundRequests,
  soundUpdate: (serverId: number, names: string[]) =>
    deliver(SocketEventType.SOUNDBOARD_UPDATED, { serverId, sounds: sounds(names) }),
  changeUser: (id: number) => {
    user.id = id;
    control.render();
  },
};
const sounds = (names: string[]) => names.map((name, index) => ({ id: index + 1, name }));
api.soundboard.list = ((serverId: number) =>
  new Promise((resolve, reject) => {
    soundRequests.push({
      serverId,
      answer: (names: string[]) => completeRequest(() => resolve({ sounds: sounds(names) })),
      reject: (error: Error) => completeRequest(() => reject(error)),
    });
  })) as any;
Object.assign(window, { asyncHooks: control });

function Harness() {
  const [query, setQuery] = useState("");
  const [scope, setScope] = useState<string | null>("channel:1");
  const [serverId, setServerId] = useState<number | null>(null);
  const [, render] = useState(0);
  const search = useMessageSearch(
    query,
    scope,
    (term, options) =>
      new Promise<ISearchMessagesResponse>((resolve, reject) => {
        searches.push({
          scope,
          query: term,
          offset: options.offset,
          signal: options.signal,
          answer: (ids: number[], total: number) =>
            completeRequest(() =>
              resolve({
                items: ids.map((id) => ({ message: { id } })),
                estimatedTotal: total,
              } as ISearchMessagesResponse),
            ),
          reject: (error: Error) => completeRequest(() => reject(error)),
        });
      }),
    { pageSize: 2 },
  );
  const soundboard = useServerSoundboard(serverId);
  control.setSearch = (term: string, key: string | null) =>
    flushSync(() => {
      setQuery(term);
      setScope(key);
    });
  control.setServer = (id: number | null) => flushSync(() => setServerId(id));
  control.render = () => flushSync(() => render((value) => value + 1));
  control.more = () => flushSync(search.loadMore);
  control.retry = () => flushSync(search.retry);
  control.reloadSounds = () => flushSync(soundboard.reload);
  control.snapshot = () => ({
    items: search.items.map((item) => item.message.id),
    state: search.state,
    hasMore: search.hasMore,
    sounds: soundboard.sounds?.map((sound) => sound.name) ?? null,
    soundError: soundboard.error,
  });
  return (
    <>
      {/* no DataBootstrap here: the soundboard store's events come through its bridge, which re-renders with
          this harness, so an account changed in place is seen */}
      <DataStoresBridge />
      <output>{JSON.stringify(control.snapshot())}</output>
    </>
  );
}

createRoot(document.getElementById("root")!).render(<Harness />);
