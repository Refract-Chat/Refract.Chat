import { memo, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { Copy, ExternalLink, LocateFixed, MapPin, Minus, Plus } from "lucide-react";
import {
  clampMapZoom,
  locationPreviewLayout,
  projectMapLocation,
  unprojectMapLocation,
  type SharedMapLocation,
} from "@refract-chat/sdk";

/** The picker viewport, scaled uniformly so a narrow chat keeps the same map frame. */
export const LocationPreview = memo(function LocationPreview({ location }: { location: SharedMapLocation }) {
  const mapRef = useRef<HTMLSpanElement>(null);
  const viewRef = useRef({ center: location.center, zoom: location.zoom });
  const pointersRef = useRef(new Map<number, { x: number; y: number }>());
  const dragRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    center: SharedMapLocation["center"];
    zoom: number;
  } | null>(null);
  const pinchRef = useRef<{ distance: number; zoom: number; anchorX: number; anchorY: number } | null>(null);
  const [width, setWidth] = useState(0);
  const [view, setView] = useState(viewRef.current);
  const [tileFailed, setTileFailed] = useState(false);
  const [wheelActive, setWheelActive] = useState(false);
  const wheelActiveRef = useRef(false);
  const [copyStatus, setCopyStatus] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    viewRef.current = { center: location.center, zoom: location.zoom };
    setView(viewRef.current);
    setTileFailed(false);
    wheelActiveRef.current = false;
    setWheelActive(false);
    setCopyStatus("idle");
    pointersRef.current.clear();
    dragRef.current = null;
    pinchRef.current = null;
  }, [location]);

  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current);
    },
    [],
  );

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(map);
    const wheel = (event: WheelEvent) => {
      if (!wheelActiveRef.current) return;
      event.preventDefault();
      event.stopPropagation();
      if (pointersRef.current.size || !event.deltaY) return;
      const current = viewRef.current;
      const rect = map.getBoundingClientRect();
      const scale = rect.width / location.width;
      const level = clampMapZoom(current.zoom - event.deltaY / 300);
      const origin = projectMapLocation(current.center.latitude, current.center.longitude, current.zoom);
      const x = (event.clientX - rect.left - rect.width / 2) / scale;
      const y = (event.clientY - rect.top - rect.height / 2) / scale;
      const factor = 2 ** (level - current.zoom);
      viewRef.current = {
        center: unprojectMapLocation((origin.x + x) * factor - x, (origin.y + y) * factor - y, level),
        zoom: level,
      };
      setView(viewRef.current);
    };
    map.addEventListener("wheel", wheel, { passive: false });
    return () => {
      observer.disconnect();
      map.removeEventListener("wheel", wheel);
    };
  }, [location.width]);

  const layout = useMemo(
    () => (width > 0 ? locationPreviewLayout({ ...location, center: view.center, zoom: view.zoom }, width) : null),
    [location, view, width],
  );
  const coordinates = `${location.marker.latitude.toFixed(6)}, ${location.marker.longitude.toFixed(6)}`;
  const zoom = (delta: number) => {
    const current = viewRef.current;
    viewRef.current = { ...current, zoom: clampMapZoom(current.zoom + delta) };
    setView(viewRef.current);
  };
  const returnToPin = () => {
    viewRef.current = { center: location.marker, zoom: location.zoom };
    setView(viewRef.current);
    setTileFailed(false);
  };
  const copyCoordinates = () => {
    void (navigator.clipboard?.writeText(coordinates) ?? Promise.reject())
      .then(
        () => setCopyStatus("copied"),
        () => setCopyStatus("failed"),
      )
      .finally(() => {
        if (copyTimer.current) clearTimeout(copyTimer.current);
        copyTimer.current = setTimeout(() => setCopyStatus("idle"), 2200);
      });
  };
  const beginGesture = (element: HTMLSpanElement) => {
    const points = [...pointersRef.current.entries()];
    const current = viewRef.current;
    if (points.length >= 2) {
      const [a, b] = points.map(([, point]) => point);
      const rect = element.getBoundingClientRect();
      const scale = rect.width / location.width;
      const origin = projectMapLocation(current.center.latitude, current.center.longitude, current.zoom);
      dragRef.current = null;
      pinchRef.current = {
        distance: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
        zoom: current.zoom,
        anchorX: origin.x + ((a.x + b.x) / 2 - rect.left - rect.width / 2) / scale,
        anchorY: origin.y + ((a.y + b.y) / 2 - rect.top - rect.height / 2) / scale,
      };
    } else if (points.length === 1) {
      const [pointerId, point] = points[0];
      pinchRef.current = null;
      dragRef.current = { pointerId, ...point, ...current };
    } else {
      dragRef.current = null;
      pinchRef.current = null;
    }
  };
  const endPointer = (event: PointerEvent<HTMLSpanElement>) => {
    if (!pointersRef.current.delete(event.pointerId)) return;
    // Rebase on the current view so lifting either finger continues as a pan.
    beginGesture(event.currentTarget);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return (
    <span
      data-location-preview
      className="my-1 inline-block max-w-full overflow-hidden rounded-lg border border-foreground/15 bg-secondary align-bottom whitespace-normal"
      style={{ width: Math.min(420, location.width) }}>
      <span
        ref={mapRef}
        data-location-map
        role="application"
        tabIndex={0}
        aria-label={`Map showing a pin at ${coordinates}. Drag to pan or pinch to zoom. Click the map to enable scroll zoom, then use the wheel or zoom buttons.`}
        className="relative block w-full touch-none cursor-grab overflow-hidden bg-secondary focus-visible:outline-2 focus-visible:outline-primary active:cursor-grabbing"
        style={{ aspectRatio: `${location.width} / ${location.height}` }}
        onClick={() => {
          wheelActiveRef.current = true;
          setWheelActive(true);
        }}
        onBlur={(event) => {
          if (event.currentTarget.contains(event.relatedTarget)) return;
          wheelActiveRef.current = false;
          setWheelActive(false);
        }}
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
            const scale = rect.width / location.width;
            const distance = Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
            const level = clampMapZoom(pinch.zoom + Math.log2(distance / pinch.distance));
            const factor = 2 ** (level - pinch.zoom);
            viewRef.current = {
              center: unprojectMapLocation(
                pinch.anchorX * factor - ((a.x + b.x) / 2 - rect.left - rect.width / 2) / scale,
                pinch.anchorY * factor - ((a.y + b.y) / 2 - rect.top - rect.height / 2) / scale,
                level,
              ),
              zoom: level,
            };
            setView(viewRef.current);
            return;
          }
          const drag = dragRef.current;
          if (!drag || drag.pointerId !== event.pointerId) return;
          const scale = event.currentTarget.clientWidth / location.width;
          const origin = projectMapLocation(drag.center.latitude, drag.center.longitude, drag.zoom);
          viewRef.current = {
            center: unprojectMapLocation(
              origin.x - (event.clientX - drag.x) / scale,
              origin.y - (event.clientY - drag.y) / scale,
              drag.zoom,
            ),
            zoom: drag.zoom,
          };
          setView(viewRef.current);
        }}
        onPointerUp={endPointer}
        onPointerCancel={endPointer}
        onLostPointerCapture={endPointer}
        onKeyDown={(event) => {
          const offsets: Record<string, [number, number]> = {
            ArrowLeft: [-60, 0],
            ArrowRight: [60, 0],
            ArrowUp: [0, -60],
            ArrowDown: [0, 60],
          };
          if (offsets[event.key]) {
            const current = viewRef.current;
            const origin = projectMapLocation(current.center.latitude, current.center.longitude, current.zoom);
            const scale = (layout?.width ?? location.width) / location.width;
            const [x, y] = offsets[event.key];
            viewRef.current = {
              center: unprojectMapLocation(origin.x + x / scale, origin.y + y / scale, current.zoom),
              zoom: current.zoom,
            };
            setView(viewRef.current);
          } else if (event.key === "+" || event.key === "=") zoom(1);
          else if (event.key === "-") zoom(-1);
          else return;
          event.preventDefault();
        }}>
        <span className="pointer-events-none absolute inset-0 [filter:saturate(.72)_contrast(.94)_brightness(.88)]">
          {layout?.tiles.map((tile) => (
            <img
              key={tile.key}
              src={tile.url}
              alt=""
              loading="lazy"
              draggable={false}
              referrerPolicy="strict-origin-when-cross-origin"
              width={tile.size}
              height={tile.size}
              className="absolute max-w-none"
              style={{ left: tile.left, top: tile.top, width: tile.size, height: tile.size }}
              onError={() => setTileFailed(true)}
            />
          ))}
        </span>
        <span className="pointer-events-none absolute inset-0 bg-primary/5" />
        {layout?.marker.visible && (
          <MapPin
            data-location-marker
            aria-hidden="true"
            size={32 * (layout.width / location.width)}
            className="pointer-events-none absolute -translate-x-1/2 -translate-y-full fill-primary text-foreground drop-shadow-md"
            style={{ left: layout.marker.x, top: layout.marker.y }}
          />
        )}
        <a
          href={location.url}
          target="_blank"
          rel="noopener noreferrer nofollow"
          aria-label={`Open location ${coordinates} in OpenStreetMap`}
          title="Open in OpenStreetMap"
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => event.stopPropagation()}
          className="absolute left-2 top-2 rounded border border-foreground/20 bg-background/90 p-1 text-foreground shadow-sm">
          <ExternalLink size={14} />
        </a>
        <span className="absolute right-2 top-2 flex flex-col gap-1">
          <button
            type="button"
            aria-label="Return to pin"
            title="Return to pin"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              returnToPin();
            }}
            className="rounded border border-foreground/20 bg-background/90 p-1 text-foreground shadow-sm">
            <LocateFixed size={14} />
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              zoom(1);
            }}
            disabled={view.zoom >= 19}
            className="rounded border border-foreground/20 bg-background/90 p-1 text-foreground shadow-sm disabled:opacity-40">
            <Plus size={14} />
          </button>
          <button
            type="button"
            aria-label="Zoom out"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => {
              event.stopPropagation();
              zoom(-1);
            }}
            disabled={view.zoom <= 1}
            className="rounded border border-foreground/20 bg-background/90 p-1 text-foreground shadow-sm disabled:opacity-40">
            <Minus size={14} />
          </button>
        </span>
        {!wheelActive && !tileFailed && (
          <span className="pointer-events-none absolute bottom-2 left-2 rounded bg-background/90 px-2 py-1 text-[10px] text-foreground">
            Click map to enable scroll zoom
          </span>
        )}
        {tileFailed && (
          <span className="pointer-events-none absolute bottom-2 left-2 rounded bg-popover/90 px-2 py-1 text-xs text-foreground">
            Map tiles unavailable
          </span>
        )}
      </span>
      <span className="flex min-w-0 items-center justify-between gap-2 px-2 py-1 text-[10px] text-foreground/70">
        <button
          type="button"
          aria-label={`Copy coordinates ${coordinates}`}
          title="Copy coordinates"
          onClick={copyCoordinates}
          className="inline-flex min-w-0 items-center gap-1 truncate text-xs underline-offset-2 hover:underline">
          <Copy size={10} aria-hidden="true" className="shrink-0" />
          {copyStatus === "copied" ? "Copied!" : copyStatus === "failed" ? "Copy failed" : coordinates}
        </button>
        <span role="status" className="sr-only">
          {copyStatus === "copied" ? "Coordinates copied" : copyStatus === "failed" ? "Could not copy coordinates" : ""}
        </span>
        <a
          href="https://www.openstreetmap.org/copyright"
          target="_blank"
          rel="noopener noreferrer"
          className="shrink-0 whitespace-nowrap underline">
          © OpenStreetMap contributors
        </a>
      </span>
    </span>
  );
});
