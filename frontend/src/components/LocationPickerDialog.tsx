import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { LocateFixed, MapPin, Minus, Plus } from "lucide-react";
import {
  MAP_MAX_ZOOM,
  MAP_MIN_ZOOM,
  MAP_TILE_SIZE,
  buildOpenStreetMapLocation,
  clampLocation,
  clampMapZoom,
  mapMarkerOffset,
  projectMapLocation,
  unprojectMapLocation,
  type MapLocation,
} from "@refract-chat/sdk";
import {
  GlassModal,
  GlassModalContent,
  GlassModalDescription,
  GlassModalHeader,
  GlassModalTitle,
} from "./ui/glass-modal";

export function LocationPickerDialog({
  open,
  onOpenChange,
  onSelect,
  onAfterClose,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSelect: (url: string) => void;
  onAfterClose: () => void;
}) {
  return (
    <GlassModal open={open} onOpenChange={onOpenChange}>
      <GlassModalContent
        className="max-h-[calc(100dvh-2rem)] max-w-[min(36rem,calc(100vw-2rem))] overflow-y-auto"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onAfterClose();
        }}>
        <GlassModalHeader>
          <GlassModalTitle>Drop a location pin</GlassModalTitle>
          <GlassModalDescription>
            Drag to explore, scroll or pinch to zoom, then click to place a pin. Your location is only requested when
            you choose it.
          </GlassModalDescription>
        </GlassModalHeader>
        <LocationPicker
          onCancel={() => onOpenChange(false)}
          onSelect={(url) => {
            onSelect(url);
            onOpenChange(false);
          }}
        />
      </GlassModalContent>
    </GlassModal>
  );
}

const controlClass =
  "inline-flex items-center justify-center gap-2 rounded-md border border-foreground/15 px-3 py-2 text-sm transition-colors hover:bg-foreground/10 disabled:opacity-40";

function LocationPicker({ onCancel, onSelect }: { onCancel: () => void; onSelect: (url: string) => void }) {
  const [view, setView] = useState(() => clampLocation(0, 0, 2));
  const [pin, setPin] = useState<{ latitude: number; longitude: number } | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [locating, setLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mapRef = useRef<HTMLDivElement>(null);
  const requestRef = useRef(0);
  const viewRef = useRef(view);
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const multiTouchRef = useRef(false);
  const pinchRef = useRef<{
    distance: number;
    zoom: number;
    anchorX: number;
    anchorY: number;
  } | null>(null);
  const dragRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    centreX: number;
    centreY: number;
    zoom: number;
    moved: boolean;
  } | null>(null);
  const applyView = useCallback((next: MapLocation) => {
    // Gesture events can arrive before React renders the previous position.
    viewRef.current = next;
    setView(next);
  }, []);

  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      if (pointersRef.current.size || !event.deltaY) return;
      const rect = element.getBoundingClientRect();
      const current = viewRef.current;
      // Browsers deliver trackpad pinches as small Ctrl+wheel deltas.
      const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1;
      const level = clampMapZoom(current.zoom - (event.deltaY * units) / (event.ctrlKey ? 100 : 300));
      const scale = 2 ** (level - current.zoom);
      const origin = projectMapLocation(current.latitude, current.longitude, current.zoom);
      const x = event.clientX - rect.left - rect.width / 2;
      const y = event.clientY - rect.top - rect.height / 2;
      applyView({
        ...unprojectMapLocation((origin.x + x) * scale - x, (origin.y + y) * scale - y, level),
        zoom: level,
      });
    };
    // React's delegated wheel listener is passive; the map must own this gesture
    // so scrolling here never moves the modal or zooms the surrounding page.
    element.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      element.removeEventListener("wheel", wheel);
      requestRef.current += 1;
    };
  }, [applyView]);

  const centre = projectMapLocation(view.latitude, view.longitude, view.zoom);
  const tiles = useMemo(() => {
    if (!size.width || !size.height) return [];
    const origin = projectMapLocation(view.latitude, view.longitude, view.zoom);
    const left = origin.x - size.width / 2;
    const top = origin.y - size.height / 2;
    const tileZoom = Math.floor(view.zoom);
    const tileSize = MAP_TILE_SIZE * 2 ** (view.zoom - tileZoom);
    const count = 2 ** tileZoom;
    const result: { key: string; url: string; left: number; top: number; size: number }[] = [];
    for (
      let row = Math.max(0, Math.floor(top / tileSize));
      row <= Math.min(count - 1, Math.floor((top + size.height) / tileSize));
      row += 1
    ) {
      for (
        let column = Math.floor(left / tileSize);
        column <= Math.floor((left + size.width) / tileSize);
        column += 1
      ) {
        const tileX = ((column % count) + count) % count;
        result.push({
          key: `${tileZoom}/${column}/${row}`,
          url: `https://tile.openstreetmap.org/${tileZoom}/${tileX}/${row}.png`,
          left: column * tileSize - left,
          top: row * tileSize - top,
          size: tileSize,
        });
      }
    }
    return result;
  }, [view, size]);

  const pinOffset = pin ? mapMarkerOffset(pin, view, view.zoom) : null;
  const zoom = (delta: number) => {
    const current = viewRef.current;
    applyView(clampLocation(current.latitude, current.longitude, Math.round(current.zoom) + delta));
  };

  const beginGesture = (element: HTMLDivElement) => {
    const points = [...pointersRef.current.entries()];
    const current = viewRef.current;
    const origin = projectMapLocation(current.latitude, current.longitude, current.zoom);
    if (points.length >= 2) {
      const [a, b] = points.map(([, point]) => point);
      const rect = element.getBoundingClientRect();
      multiTouchRef.current = true;
      dragRef.current = null;
      pinchRef.current = {
        distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
        zoom: current.zoom,
        anchorX: origin.x + (a.x + b.x) / 2 - rect.left - rect.width / 2,
        anchorY: origin.y + (a.y + b.y) / 2 - rect.top - rect.height / 2,
      };
    } else if (points.length === 1) {
      const [pointerId, point] = points[0];
      pinchRef.current = null;
      dragRef.current = {
        pointerId,
        x: point.x,
        y: point.y,
        centreX: origin.x,
        centreY: origin.y,
        zoom: current.zoom,
        moved: multiTouchRef.current,
      };
    } else {
      pinchRef.current = null;
      dragRef.current = null;
      multiTouchRef.current = false;
    }
  };

  const endPointer = (event: PointerEvent<HTMLDivElement>, cancelled = false) => {
    if (!pointersRef.current.has(event.pointerId)) return;
    const drag = dragRef.current;
    if (
      !cancelled &&
      !multiTouchRef.current &&
      drag &&
      !drag.moved &&
      Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <= 4
    ) {
      const rect = event.currentTarget.getBoundingClientRect();
      const current = viewRef.current;
      const origin = projectMapLocation(current.latitude, current.longitude, current.zoom);
      setPin(
        unprojectMapLocation(
          origin.x + event.clientX - rect.left - rect.width / 2,
          origin.y + event.clientY - rect.top - rect.height / 2,
          current.zoom,
        ),
      );
    }
    if (cancelled) multiTouchRef.current = true;
    pointersRef.current.delete(event.pointerId);
    beginGesture(event.currentTarget);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  const locate = () => {
    if (!navigator.geolocation) {
      setError("This device cannot provide a location. Choose a point on the map instead.");
      return;
    }
    setLocating(true);
    setError(null);
    const request = ++requestRef.current;
    navigator.geolocation.getCurrentPosition(
      ({ coords }) => {
        if (request !== requestRef.current) return;
        const location = clampLocation(coords.latitude, coords.longitude, 15);
        applyView(location);
        setPin(location);
        setLocating(false);
      },
      () => {
        if (request !== requestRef.current) return;
        setLocating(false);
        setError("Your location could not be found. You can still choose a point on the map.");
      },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={locate} disabled={locating} className={controlClass}>
          <LocateFixed size={16} />
          {locating ? "Finding location…" : "Use my location"}
        </button>
        <button type="button" onClick={() => setPin(view)} className={controlClass}>
          Pin map centre
        </button>
        <div className="ml-auto flex gap-1">
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => zoom(-1)}
            disabled={view.zoom <= MAP_MIN_ZOOM}
            className={controlClass}>
            <Minus size={16} />
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => zoom(1)}
            disabled={view.zoom >= MAP_MAX_ZOOM}
            className={controlClass}>
            <Plus size={16} />
          </button>
        </div>
      </div>
      <div>
        <div
          ref={mapRef}
          role="application"
          aria-label="Location map. Drag to pan, scroll or pinch to zoom, click to pin. Arrow keys move the map; Enter pins the centre; plus and minus zoom."
          tabIndex={0}
          className="relative h-72 touch-none select-none overflow-hidden rounded-t-lg border border-foreground/15 bg-secondary cursor-crosshair focus:outline-none focus:ring-2 focus:ring-primary"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.focus();
            event.currentTarget.setPointerCapture(event.pointerId);
            pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            beginGesture(event.currentTarget);
          }}
          onPointerMove={(event) => {
            if (!pointersRef.current.has(event.pointerId)) return;
            pointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
            const pinch = pinchRef.current;
            const [a, b] = [...pointersRef.current.values()];
            if (pinch && a && b) {
              const rect = event.currentTarget.getBoundingClientRect();
              const distance = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
              const level = clampMapZoom(pinch.zoom + Math.log2(distance / pinch.distance));
              const scale = 2 ** (level - pinch.zoom);
              applyView({
                ...unprojectMapLocation(
                  pinch.anchorX * scale - ((a.x + b.x) / 2 - rect.left - rect.width / 2),
                  pinch.anchorY * scale - ((a.y + b.y) / 2 - rect.top - rect.height / 2),
                  level,
                ),
                zoom: level,
              });
              return;
            }
            const drag = dragRef.current;
            if (!drag || drag.pointerId !== event.pointerId) return;
            const dx = event.clientX - drag.x;
            const dy = event.clientY - drag.y;
            if (Math.hypot(dx, dy) > 4) drag.moved = true;
            if (drag.moved)
              applyView({ ...unprojectMapLocation(drag.centreX - dx, drag.centreY - dy, drag.zoom), zoom: drag.zoom });
          }}
          onPointerUp={(event) => endPointer(event)}
          onPointerCancel={(event) => endPointer(event, true)}
          onLostPointerCapture={(event) => endPointer(event, true)}
          onKeyDown={(event) => {
            const offsets: Record<string, [number, number]> = {
              ArrowLeft: [-80, 0],
              ArrowRight: [80, 0],
              ArrowUp: [0, -80],
              ArrowDown: [0, 80],
            };
            const offset = offsets[event.key];
            if (offset)
              applyView({
                ...unprojectMapLocation(centre.x + offset[0], centre.y + offset[1], view.zoom),
                zoom: view.zoom,
              });
            else if (event.key === "Enter" || event.key === " ") setPin(view);
            else if (event.key === "+" || event.key === "=") zoom(1);
            else if (event.key === "-") zoom(-1);
            else return;
            event.preventDefault();
          }}>
          {tiles.map((tile) => (
            <img
              key={tile.key}
              src={tile.url}
              alt=""
              draggable={false}
              referrerPolicy="strict-origin-when-cross-origin"
              className="pointer-events-none absolute max-w-none [filter:saturate(.72)_contrast(.94)_brightness(.88)]"
              width={tile.size}
              height={tile.size}
              style={{ left: tile.left, top: tile.top, width: tile.size, height: tile.size }}
              onError={() => setError("Map tiles could not be loaded. Try again or use your current location.")}
            />
          ))}
          <span className="pointer-events-none absolute inset-0 bg-primary/5" />
          {pinOffset && (
            <MapPin
              aria-label="Selected location"
              className="pointer-events-none absolute -translate-x-1/2 -translate-y-full fill-primary text-foreground drop-shadow-md"
              size={32}
              style={{ left: size.width / 2 + pinOffset.x, top: size.height / 2 + pinOffset.y }}
            />
          )}
        </div>
        <div className="flex flex-wrap justify-between gap-2 rounded-b-lg border border-t-0 border-foreground/15 px-2 py-1 text-xs text-foreground/60">
          <span>Zoom {Number(view.zoom.toFixed(1))} · scroll or pinch to zoom · click to drop a pin</span>
          <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="underline">
            © OpenStreetMap contributors
          </a>
        </div>
      </div>
      {error && (
        <p role="status" className="text-sm text-foreground/70">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p aria-live="polite" className="text-sm text-foreground/70">
          {pin ? `${pin.latitude.toFixed(6)}, ${pin.longitude.toFixed(6)}` : "Choose a location to share."}
        </p>
        <div className="flex gap-2">
          <button type="button" onClick={onCancel} className={controlClass}>
            Cancel
          </button>
          <button
            type="button"
            disabled={!pin}
            onClick={() =>
              pin &&
              onSelect(
                buildOpenStreetMapLocation(pin.latitude, pin.longitude, view.zoom, {
                  latitude: view.latitude,
                  longitude: view.longitude,
                  width: size.width,
                  height: size.height,
                }),
              )
            }
            className={`${controlClass} bg-primary/20 font-medium`}>
            Insert location
          </button>
        </div>
      </div>
    </>
  );
}
