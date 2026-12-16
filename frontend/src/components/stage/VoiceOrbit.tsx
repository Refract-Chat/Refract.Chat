import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { TrackRefContext, VideoTrack, type TrackReferenceOrPlaceholder } from "@livekit/components-react";

import { useMotion } from "../../contexts/ThemeContext";
import { voiceStatus, type CallPerson } from "../../hooks/useCallPeople";
import { MIRRORED_VIDEO_CLASS, useMirrorCamera } from "../../hooks/useMirrorCamera";
import { BotBadge } from "../BotBadge";
import { UserAvatar } from "../UserAvatar";
import { UserMenu, type VoiceMenuContext } from "../UserMenu";
import { cn } from "../ui/utils";
import { VoiceAfkIcon, VoiceStatusIcons } from "../VoiceStatusIcons";
import { OrbitOrb } from "./OrbitSkeleton";
import { createOrbitLight, type OrbitLightTarget } from "./orbitLight";

const PER_PAGE = 8;
const FULL_TURN = Math.PI * 2;

interface VoiceOrbitProps {
  people: CallPerson[];
  /** cameras this viewer can see, by participant sid */
  cameras: Map<string, TrackReferenceOrPlaceholder>;
  /** who has the call's activity open */
  inActivity: number[];
  /** shows someone's camera large */
  onShowCamera: (sid: string) => void;
  channelName: string;
  serverId?: number;
  voice?: VoiceMenuContext;
}

/**
 * The call when nothing is shared: its people circling the room's name, a
 * camera in place of their picture, which a click shows large.
 */
export function VoiceOrbit({
  people,
  cameras,
  inActivity,
  onShowCamera,
  channelName,
  serverId,
  voice,
}: VoiceOrbitProps) {
  const { still } = useMotion();
  const [requestedPage, setRequestedPage] = useState(0);
  const pageCount = Math.max(1, Math.ceil(people.length / PER_PAGE));
  const page = Math.min(requestedPage, pageCount - 1);
  const shown = people.slice(page * PER_PAGE, page * PER_PAGE + PER_PAGE);
  const talking = people.some((person) => person.speaking);
  // State, not a ref: the orbit is a new element whenever it comes back (after
  // something was shown on the stage), and its people have to be placed again.
  const [orbit, setOrbit] = useState<HTMLDivElement | null>(null);
  const phase = useRef(0.55);
  const speed = useRef(0);
  const speaking = useRef(talking);
  const wakeAnimation = useRef(() => {});

  useEffect(() => {
    speaking.current = talking;
    wakeAnimation.current();
  }, [talking]);

  useEffect(() => {
    if (!orbit) return;
    const canvas = orbit.querySelector<HTMLCanvasElement>(".modern-orbit-rays")!;
    const light = createOrbitLight(canvas);
    let width = 0;
    let height = 0;
    let radiusX = 0;
    let radiusY = 0;
    let cards: {
      card: HTMLElement;
      target: OrbitLightTarget;
      offsetX: number;
      offsetY: number;
      width: number;
      height: number;
    }[] = [];
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let last = 0;
    let lightActive = false;
    // read live in the loop: the system's setting and the page's visibility change without a render
    const canAnimate = () => !still && !motion.matches && !document.hidden;
    const paint = () => {
      cards.forEach(({ card, target, offsetX, offsetY, width: portraitWidth, height: portraitHeight }, index) => {
        const angle = phase.current + (index * FULL_TURN) / Math.max(cards.length, 1);
        const depth = (Math.sin(angle) + 1) / 2;
        const scale = 0.76 + depth * 0.34;
        const x = width / 2 + Math.cos(angle) * radiusX;
        const y = height / 2 + Math.sin(angle) * radiusY - Math.cos(angle) * radiusX * 0.1;
        // a tilted ellipse: nearer people are larger and brighter
        card.style.left = `${x}px`;
        card.style.top = `${y}px`;
        card.style.transform = `translate(-50%, -50%) scale(${scale})`;
        card.style.opacity = `${0.77 + depth * 0.23}`;
        card.style.zIndex = String(5 + Math.round(depth * 10));
        // Portrait centres sit above the whole card's centre because of its labels.
        // Cache layout measurements, then move hit targets with the same transform.
        target.x = x + offsetX * scale;
        target.y = y + offsetY * scale;
        target.width = portraitWidth * scale;
        target.height = portraitHeight * scale;
      });
    };
    const animate = (now: number) => {
      frame = 0;
      const elapsed = last ? Math.min((now - last) / 1000, 0.05) : 0;
      last = now;
      speed.current += ((speaking.current ? 0.15 : 0) - speed.current) * Math.min(1, elapsed * 3);
      phase.current = (phase.current + speed.current * elapsed) % FULL_TURN;
      paint();
      lightActive = light.paint(
        elapsed,
        speaking.current,
        cards.map(({ target }) => target),
      );
      if (canAnimate() && (speaking.current || speed.current > 0.0001 || lightActive))
        frame = requestAnimationFrame(animate);
    };
    const wake = () => {
      if (!frame && canAnimate()) {
        last = 0;
        frame = requestAnimationFrame(animate);
      }
    };
    const sync = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      last = 0;
      if (!canAnimate()) {
        light.clear();
        lightActive = false;
      }
      paint();
      wake();
    };
    const measure = () => {
      width = orbit.clientWidth;
      height = orbit.clientHeight;
      radiusX = width * 0.35;
      // Pixel radii preserve a visibly flat ellipse even in tall/narrow stages.
      radiusY = Math.min(radiusX * 0.48, height * 0.26);
      orbit.style.setProperty("--orbit-width", `${radiusX * 2}px`);
      orbit.style.setProperty("--orbit-height", `${radiusY * 2}px`);
      const orbRadius = (orbit.querySelector<HTMLElement>(".modern-orbit-orb")?.offsetWidth ?? 92) / 2;
      light.resize(width, height, orbRadius);
      cards.forEach((entry) => {
        const portrait = entry.target.element;
        entry.width = portrait.offsetWidth;
        entry.height = portrait.offsetHeight;
        entry.offsetX = portrait.offsetLeft + entry.width / 2 - entry.card.offsetWidth / 2;
        entry.offsetY = portrait.offsetTop + entry.height / 2 - entry.card.offsetHeight / 2;
      });
      paint();
      wake();
    };
    const resize = new ResizeObserver(measure);
    const findCards = () => {
      light.clear();
      resize.disconnect();
      cards = Array.from(orbit.querySelectorAll<HTMLElement>("[data-orbit-person]")).map((card) => ({
        card,
        target: {
          element: card.querySelector<HTMLElement>(".modern-orbit-portrait")!,
          x: 0,
          y: 0,
          width: 0,
          height: 0,
        },
        offsetX: 0,
        offsetY: 0,
        width: 0,
        height: 0,
      }));
      resize.observe(orbit);
      cards.forEach(({ card, target }) => {
        resize.observe(card);
        resize.observe(target.element);
      });
      measure();
    };
    // Someone joining, leaving or changing page adds or removes a card, and React swaps a card's
    // element when its user menu arrives; none of that re-runs this effect, so look them up again.
    const cardsChanged = new MutationObserver(findCards);
    wakeAnimation.current = wake;
    findCards();
    sync();
    cardsChanged.observe(orbit, { childList: true });
    motion.addEventListener("change", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      cancelAnimationFrame(frame);
      wakeAnimation.current = () => {};
      light.clear();
      resize.disconnect();
      cardsChanged.disconnect();
      motion.removeEventListener("change", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, [orbit, still]);

  return (
    <>
      <div ref={setOrbit} className="modern-voice-orbit" data-speaking={talking || undefined}>
        <div className="modern-orbit-path" aria-hidden="true" />
        <canvas className="modern-orbit-rays" aria-hidden="true" />
        <div className="modern-orbit-centre">
          <OrbitOrb />
          <strong className="modern-orbit-channel" title={channelName}>
            {channelName}
          </strong>
        </div>
        {shown.map((person) => (
          <OrbitPerson
            key={person.sid}
            person={person}
            camera={cameras.get(person.sid)}
            inActivity={person.userId != null && inActivity.includes(person.userId)}
            onShowCamera={() => onShowCamera(person.sid)}
            serverId={serverId}
            voice={voice}
          />
        ))}
      </div>
      {pageCount > 1 && (
        <div className="modern-voice-pager">
          <button
            type="button"
            disabled={page === 0}
            onClick={() => setRequestedPage(page - 1)}
            aria-label="Previous participants">
            <ChevronLeft size={16} />
          </button>
          <span>
            {page + 1} / {pageCount}
          </span>
          <button
            type="button"
            disabled={page === pageCount - 1}
            onClick={() => setRequestedPage(page + 1)}
            aria-label="Next participants">
            <ChevronRight size={16} />
          </button>
        </div>
      )}
    </>
  );
}

function OrbitPerson({
  person,
  camera,
  inActivity,
  onShowCamera,
  serverId,
  voice,
}: {
  person: CallPerson;
  camera?: TrackReferenceOrPlaceholder;
  inActivity: boolean;
  onShowCamera: () => void;
  serverId?: number;
  voice?: VoiceMenuContext;
}) {
  const [mirrorCamera] = useMirrorCamera();
  const status = voiceStatus(person, inActivity);
  const contents = (
    <button
      type="button"
      className="modern-orbit-person"
      onClick={camera ? onShowCamera : undefined}
      data-orbit-person
      data-orbit-sid={person.sid}
      data-speaking={person.speaking || undefined}
      data-afk={person.afk || undefined}
      data-call-user-id={person.userId}
      aria-label={`${person.name}, ${status}`}
      aria-description={camera ? "Click to show their camera large" : undefined}>
      <span className="modern-orbit-portrait" data-camera={!!camera || undefined}>
        {camera ? (
          <TrackRefContext.Provider value={camera}>
            <VideoTrack
              className={cn("h-full w-full object-cover", person.isLocal && mirrorCamera && MIRRORED_VIDEO_CLASS)}
            />
          </TrackRefContext.Provider>
        ) : (
          <UserAvatar
            userId={person.userId}
            name={person.name}
            className="modern-orbit-avatar"
            avatarClassName="h-full w-full"
            fallbackClassName="text-2xl"
            speaking={person.speaking}
          />
        )}
        <span className="modern-orbit-glint" aria-hidden="true" />
        {person.speaking && (
          <span className="modern-speaking-bars" aria-hidden="true">
            <i />
            <i />
            <i />
            <i />
            <i />
          </span>
        )}
      </span>
      <strong>
        {person.afk && <VoiceAfkIcon size={11} className="mr-1 inline align-[-1px]" />}
        {person.name}
        <BotBadge isBot={person.isBot} />
      </strong>
      <span className="modern-orbit-state" title={status} aria-hidden="true">
        <VoiceStatusIcons person={person} inActivity={inActivity} size={11} />
      </span>
    </button>
  );
  return person.userId != null ? (
    <UserMenu
      userId={person.userId}
      username={person.name}
      serverId={serverId}
      voice={voice}
      dragToSplit
      messageOnDoubleClick
      // a click on a camera shows it large; the menu is still a right-click away
      card={!camera}
      cardSide="top">
      {contents}
    </UserMenu>
  ) : (
    contents
  );
}
