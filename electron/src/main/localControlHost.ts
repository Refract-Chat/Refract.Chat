import { randomBytes } from "crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "fs";
import { createServer, type IncomingMessage, type Server } from "http";
import path from "path";
import type { Duplex } from "stream";
import { WebSocketServer, type RawData, type WebSocket } from "ws";

import {
  allowedHolds,
  checkChannels,
  checkHello,
  checkPageResult,
  checkPeople,
  checkSounds,
  checkState,
  CLOSE_GOING_AWAY,
  CLOSE_TRY_AGAIN_LATER,
  CLOSE_UNAUTHORIZED,
  COMMAND_TIMEOUT_MS,
  createToken,
  discoveryFileContents,
  HELLO_TIMEOUT_MS,
  holdKind,
  HoldTracker,
  inConnectedCall,
  MAX_CLIENTS,
  MAX_MESSAGE_BYTES,
  MAX_UNGREETED,
  ownsDiscoveryFile,
  parseCommand,
  PING_INTERVAL_MS,
  readyMessage,
  refusePress,
  resultMessage,
  SIGNED_OUT_STATE,
  type CommandResult,
  type Holds,
  type LocalControlCommand,
  type LocalControlPerson,
  type LocalControlState,
} from "./localControl.js";

/**
 * The socket of local control (localControl.ts, website/src/docs/extend/local-control.md):
 * a WebSocket server on 127.0.0.1 alone, at a port the system picks, found by
 * the discovery file it writes while it runs.
 *
 * It stands between two sides that never meet. Clients are held to the
 * protocol here, and the page is asked only for what a checked command needs;
 * what the page reports is checked again before any client is sent it. The
 * last state, channel list, sound list and people reported are kept, so a
 * client that connects is answered at once, and each is sent again only when
 * it changed.
 *
 * Who is talking (`state.speaking`) only ever names people a client has been
 * sent: it is cut down to the kept people before a state goes out, and when
 * the people change they go out first, then the state again if that changed
 * who it names.
 *
 * Holds are kept here too (push to talk, push to mute), per connection, so
 * that a connection closing ends them whatever the page or the client is
 * doing at the time.
 */

/** how the main process reaches the page; it owns the window, this does not */
export interface LocalControlPage {
  /** hand the page a checked command to run; false when there is no page to ask */
  command(requestId: number, command: LocalControlCommand): boolean;
  /** whether any client holds push to talk, and push to mute */
  holds(held: Holds): void;
}

export interface LocalControlOptions {
  /** the discovery file (discoveryFilePath) */
  file: string;
  /** this process, written to the file so a leftover one can be told from a live one */
  pid: number;
  appVersion: string;
  page: LocalControlPage;
  /** connections coming and going; never a token or anything a command carried */
  log?: (line: string) => void;
  /** shortened by the tests */
  timing?: Partial<{ helloMs: number; pingMs: number; commandMs: number }>;
}

type Channels = ReturnType<typeof checkChannels>;
type Sounds = ReturnType<typeof checkSounds>;

const REFUSED = "HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";

/** a text message's text; null for a binary one, which the protocol does not have */
function messageText(data: RawData, isBinary: boolean): string | null {
  if (isBinary) return null;
  if (Buffer.isBuffer(data)) return data.toString("utf8");
  return (Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)).toString("utf8");
}

export class LocalControlHost {
  private http: Server | null = null;
  private sockets: WebSocketServer | null = null;
  private starting: Promise<boolean> | null = null;
  private token = "";
  /** bumped by every stop, so a start that was still under way when one came does not finish */
  private stops = 0;
  private pinger: ReturnType<typeof setInterval> | null = null;

  /** connections that have said hello, each with whether it answered the last ping */
  private readonly clients = new Map<WebSocket, { alive: boolean }>();
  /** connections that have not said hello yet */
  private readonly ungreeted = new Set<WebSocket>();
  /** commands the page has been handed and not yet answered, by the number each was handed with */
  private readonly waiting = new Map<number, { socket: WebSocket; id: number; timer: ReturnType<typeof setTimeout> }>();
  private nextRequestId = 1;

  /** the state as the page reported it, checked; what commands are decided by */
  private state: LocalControlState = SIGNED_OUT_STATE;
  /** the state as clients were last sent it: who is talking is only ever someone in `people` */
  private sentState: LocalControlState = SIGNED_OUT_STATE;
  private channels: Channels = [];
  private sounds: Sounds = [];
  private people: LocalControlPerson[] = [];
  /** `people` as sent, to tell a change from the same again without writing out every picture twice */
  private peopleText = "[]";
  private peopleIds = new Set<string>();
  private readonly holds: HoldTracker<WebSocket>;

  private readonly helloMs: number;
  private readonly pingMs: number;
  private readonly commandMs: number;

  constructor(private readonly options: LocalControlOptions) {
    this.holds = new HoldTracker<WebSocket>((held) => options.page.holds(held));
    this.helloMs = options.timing?.helloMs ?? HELLO_TIMEOUT_MS;
    this.pingMs = options.timing?.pingMs ?? PING_INTERVAL_MS;
    this.commandMs = options.timing?.commandMs ?? COMMAND_TIMEOUT_MS;
  }

  get running(): boolean {
    return this.http !== null;
  }

  /** the port being listened on, or null while stopped */
  get port(): number | null {
    const address = this.http?.address();
    return address && typeof address === "object" ? address.port : null;
  }

  /**
   * Start listening and write the discovery file, with a token made for this
   * start. Resolves whether it is running: false when the system refused the
   * port or the file could not be written, with nothing left listening.
   */
  start(): Promise<boolean> {
    if (this.running) return Promise.resolve(true);
    this.starting ??= this.listen().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  private async listen(): Promise<boolean> {
    const stops = this.stops;
    const http = createServer((_request, response) => {
      response.writeHead(426, { "Content-Type": "text/plain", Connection: "close" }).end("Upgrade Required");
    });
    // compression off, and a message over the limit closes its connection
    const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES, perMessageDeflate: false });
    http.on("upgrade", (request, socket, head) => this.upgrade(sockets, request, socket, head));
    try {
      // 127.0.0.1 and no other address: nothing off this computer can reach it
      await new Promise<void>((resolve, reject) => {
        http.once("error", reject);
        http.listen(0, "127.0.0.1", () => {
          http.off("error", reject);
          resolve();
        });
      });
    } catch (error) {
      this.options.log?.(`could not listen: ${error instanceof Error ? error.message : "unknown error"}`);
      return false;
    }
    http.on("error", () => {});

    const address = http.address();
    const port = address && typeof address === "object" ? address.port : 0;
    const token = createToken(randomBytes);
    // switched off again while the port was being opened: nothing is wanted of it any more
    if (stops !== this.stops) {
      http.close();
      return false;
    }
    try {
      // written whole, then renamed into place, so a client never reads half of it
      const { file } = this.options;
      const temporary = `${file}.tmp`;
      mkdirSync(path.dirname(file), { recursive: true });
      rmSync(temporary, { force: true });
      writeFileSync(temporary, discoveryFileContents(port, token, this.options.pid), { mode: 0o600 });
      renameSync(temporary, file);
    } catch (error) {
      this.options.log?.(`could not write the discovery file: ${error instanceof Error ? error.message : "unknown"}`);
      http.close();
      return false;
    }

    this.http = http;
    this.sockets = sockets;
    this.token = token;
    this.pinger = setInterval(() => this.ping(), this.pingMs);
    this.options.log?.(`listening on 127.0.0.1:${port}`);
    return true;
  }

  /**
   * Switched off, or the app is quitting: every client is closed with 1001,
   * nothing listens any more, and the discovery file goes if it is still this
   * process's own. Safe to call when already stopped.
   */
  stop(): void {
    this.stops++;
    const http = this.http;
    if (!http) return;
    this.http = null;
    this.sockets = null;
    this.token = "";
    if (this.pinger) clearInterval(this.pinger);
    this.pinger = null;

    try {
      const { file, pid } = this.options;
      if (ownsDiscoveryFile(readFileSync(file, "utf8"), pid)) rmSync(file, { force: true });
    } catch {
      /* already gone, or another copy of the app has replaced it */
    }

    for (const { timer } of this.waiting.values()) clearTimeout(timer);
    this.waiting.clear();
    const open = [...this.clients.keys(), ...this.ungreeted];
    this.clients.clear();
    this.ungreeted.clear();
    for (const socket of open) socket.close(CLOSE_GOING_AWAY, "local control is off");
    // a client that never finishes the closing handshake is not waited for
    const lingering = setTimeout(() => open.forEach((socket) => socket.terminate()), 2000);
    lingering.unref();
    http.close();
    http.closeAllConnections();

    this.holds.clear();
    this.state = SIGNED_OUT_STATE;
    this.sentState = SIGNED_OUT_STATE;
    this.channels = [];
    this.sounds = [];
    this.keepPeople([], "[]");
    this.options.log?.("stopped");
  }

  // ---- the page's side ----

  /**
   * The page reports its state, its voice channels, its sounds or the people
   * in its call. Each is checked and clipped, kept, and sent to every client
   * only if it changed.
   */
  report(kind: unknown, value: unknown): void {
    if (!this.running) return;
    if (kind === "state") {
      const next = checkState(value);
      // a hold ends with the call it was taken in, and with the input mode it belongs to
      this.holds.limit(allowedHolds(next));
      this.state = next;
      this.sendState();
      // people are listed in a connected call alone: once the state saying it is over is out, so are they
      if (this.people.length && !inConnectedCall(next)) this.sendPeople([], "[]");
    } else if (kind === "people") {
      // in a connected call alone, as the state the page last reported has it
      const next = checkPeople(value, this.state);
      const text = JSON.stringify(next);
      if (text === this.peopleText) return;
      // someone new goes out before a state that names them as talking
      this.sendPeople(next, text);
      this.sendState();
    } else if (kind === "channels") {
      const next = checkChannels(value);
      if (JSON.stringify(next) === JSON.stringify(this.channels)) return;
      this.channels = next;
      this.broadcast({ type: "channels", servers: next });
    } else if (kind === "sounds") {
      const next = checkSounds(value);
      if (JSON.stringify(next) === JSON.stringify(this.sounds)) return;
      this.sounds = next;
      this.broadcast({ type: "sounds", servers: next });
    }
  }

  /** the page answers a command it was handed */
  answer(value: unknown): void {
    const answer = checkPageResult(value);
    if (answer) this.finish(answer.requestId, answer.result);
  }

  /**
   * The window closed, reloaded, crashed or navigated away: until a page
   * reports again, nobody is signed in and there is nothing to list. Clients
   * are told, whatever was held is let go, and commands the page will now
   * never answer are answered here.
   */
  pageGone(): void {
    this.holds.clear();
    for (const requestId of [...this.waiting.keys()]) {
      this.finish(requestId, { ok: false, error: "failed", message: "The app's page went away" });
    }
    this.report("state", null);
    this.report("channels", null);
    this.report("sounds", null);
    this.report("people", null);
  }

  /** the state as a client is to be sent it: talking is only ever someone it has been sent in `people` */
  private shownState(): LocalControlState {
    const { speaking } = this.state;
    const listed = speaking.filter((id) => this.peopleIds.has(id));
    return listed.length === speaking.length ? this.state : { ...this.state, speaking: listed };
  }

  /** send the state to every client, if what they would be sent changed */
  private sendState(): void {
    const next = this.shownState();
    if (JSON.stringify(next) === JSON.stringify(this.sentState)) return;
    this.sentState = next;
    this.broadcast({ type: "state", state: next });
  }

  private keepPeople(people: LocalControlPerson[], text: string): void {
    this.people = people;
    this.peopleText = text;
    this.peopleIds = new Set(people.map((person) => person.id));
  }

  /** keep the people, and send them to every client; `text` is them written out */
  private sendPeople(people: LocalControlPerson[], text: string): void {
    this.keepPeople(people, text);
    this.broadcast(`{"type":"people","people":${text}}`);
  }

  // ---- connections ----

  private upgrade(sockets: WebSocketServer, request: IncomingMessage, socket: Duplex, head: Buffer): void {
    socket.on("error", () => {});
    // A browser names the page that is connecting in every WebSocket request,
    // and nothing in a browser may use this socket; a real client names none.
    // The limits are checked before the upgrade too, so a refusal costs nothing.
    if (
      this.sockets !== sockets ||
      request.headers.origin !== undefined ||
      this.clients.size >= MAX_CLIENTS ||
      this.ungreeted.size >= MAX_UNGREETED
    ) {
      socket.end(REFUSED);
      return;
    }
    sockets.handleUpgrade(request, socket, head, (accepted) => this.accept(accepted));
  }

  private accept(socket: WebSocket): void {
    this.ungreeted.add(socket);
    const helloTimer = setTimeout(() => socket.close(CLOSE_UNAUTHORIZED, "no hello"), this.helloMs);

    socket.on("error", () => {});
    socket.on("pong", () => {
      const client = this.clients.get(socket);
      if (client) client.alive = true;
    });
    socket.on("message", (data, isBinary) => {
      const text = messageText(data, isBinary);
      if (this.clients.has(socket)) {
        this.receive(socket, text);
        return;
      }
      // until it has said hello, nothing else is listened to and nothing is acted on
      if (!this.ungreeted.has(socket)) return;
      const hello = checkHello(text, this.token);
      if (!hello.accepted) {
        socket.close(hello.code, hello.reason);
        return;
      }
      clearTimeout(helloTimer);
      this.ungreeted.delete(socket);
      // every other connection may have said hello while this one was thinking about it
      if (this.clients.size >= MAX_CLIENTS) {
        socket.close(CLOSE_TRY_AGAIN_LATER, "too many clients");
        return;
      }
      this.clients.set(socket, { alive: true });
      this.options.log?.(`client connected: ${hello.client}`);
      // The state comes before the people, as the protocol orders them, so it
      // can name nobody as talking yet: whoever is follows the people they are in.
      const state = this.sentState;
      const first = state.speaking.length ? { ...state, speaking: SIGNED_OUT_STATE.speaking } : state;
      this.send(socket, readyMessage(this.options.appVersion));
      this.send(socket, { type: "state", state: first });
      this.send(socket, { type: "channels", servers: this.channels });
      this.send(socket, { type: "sounds", servers: this.sounds });
      this.send(socket, `{"type":"people","people":${this.peopleText}}`);
      if (first !== state) this.send(socket, { type: "state", state });
    });
    socket.on("close", () => {
      clearTimeout(helloTimer);
      this.ungreeted.delete(socket);
      if (!this.clients.delete(socket)) return;
      this.options.log?.("client disconnected");
      // whatever it was holding is let go: a hold never outlives its connection
      this.holds.drop(socket);
      for (const [requestId, waiting] of this.waiting) {
        if (waiting.socket !== socket) continue;
        clearTimeout(waiting.timer);
        this.waiting.delete(requestId);
      }
    });
  }

  /** every 15 seconds; a client that has not answered the last ping by the next is dropped */
  private ping(): void {
    for (const [socket, client] of this.clients) {
      if (!client.alive) {
        socket.terminate();
        continue;
      }
      client.alive = false;
      socket.ping();
    }
  }

  // ---- commands ----

  private receive(socket: WebSocket, text: string | null): void {
    const parsed = parseCommand(text);
    if (!parsed) return;
    if ("refusal" in parsed) {
      this.send(socket, resultMessage(parsed.id, parsed.refusal));
      return;
    }
    const result = this.run(socket, parsed.id, parsed.command);
    if (result) this.send(socket, resultMessage(parsed.id, result));
  }

  /** run a checked command; the result when it is known now, or null when the page will give it */
  private run(socket: WebSocket, id: number, command: LocalControlCommand): CommandResult | null {
    if (!this.state.signedIn) return { ok: false, error: "not_ready", message: "Nobody is signed in" };

    // A hold is this process's to keep, from the state the page last reported:
    // letting go must never wait on a page that may be busy, or gone.
    if (command.action === "pushToTalk" || command.action === "pushToMute") {
      const kind = holdKind(command.action);
      const refused = command.pressed ? refusePress(this.state, kind) : null;
      if (refused === "not_in_call") return { ok: false, error: refused, message: "Not connected to a call" };
      if (refused) return { ok: false, error: refused, message: "The microphone is in the other input mode" };
      this.holds.set(socket, kind, command.pressed);
      return { ok: true };
    }

    const requestId = this.nextRequestId++;
    const timer = setTimeout(
      () => this.finish(requestId, { ok: false, error: "timeout", message: "The app did not answer in time" }),
      this.commandMs,
    );
    this.waiting.set(requestId, { socket, id, timer });
    if (!this.options.page.command(requestId, command)) {
      clearTimeout(timer);
      this.waiting.delete(requestId);
      return { ok: false, error: "not_ready", message: "The app's window is closed" };
    }
    return null;
  }

  /** answer a command the page was handed: once, whichever of its answer, the timeout or its going away comes first */
  private finish(requestId: number, result: CommandResult): void {
    const waiting = this.waiting.get(requestId);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.waiting.delete(requestId);
    this.send(waiting.socket, resultMessage(waiting.id, result));
  }

  /** a message, or one already written out */
  private send(socket: WebSocket, message: object | string): void {
    if (socket.readyState === socket.OPEN) {
      socket.send(typeof message === "string" ? message : JSON.stringify(message));
    }
  }

  /** written out once for every client: `people` can be large, with its pictures */
  private broadcast(message: object | string): void {
    const text = typeof message === "string" ? message : JSON.stringify(message);
    for (const socket of this.clients.keys()) this.send(socket, text);
  }
}
