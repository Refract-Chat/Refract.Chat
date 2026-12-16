import { useLayoutEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";

/** Touch browsers hide native scrollbars until a gesture; show overflow immediately. */
export function MenuScrollCue() {
  const anchor = useRef<HTMLSpanElement>(null);
  const [moreBelow, setMoreBelow] = useState(false);

  useLayoutEffect(() => {
    const menu = anchor.current?.parentElement;
    if (!menu) return;
    const positioner = menu.parentElement;
    const measure = () => {
      setMoreBelow(menu.scrollHeight - menu.clientHeight - menu.scrollTop > 1);
      // Radix flips side-opening submenus but cannot move them across their
      // anchor when neither side fits on a phone. Allow them to overlap their
      // parent, keeping every option on-screen without changing keyboard flow.
      if (positioner) {
        const left = positioner.getBoundingClientRect().left;
        const maxLeft = Math.max(12, document.documentElement.clientWidth - 12 - menu.offsetWidth);
        const offset = Math.min(Math.max(left, 12), maxLeft) - left;
        menu.style.setProperty("--menu-viewport-offset", `${offset}px`);
      }
    };
    const resize = new ResizeObserver(measure);
    const observe = () => {
      resize.disconnect();
      resize.observe(menu);
      for (const child of menu.children) resize.observe(child);
      measure();
    };
    const mutation = new MutationObserver(observe);
    mutation.observe(menu, { childList: true, subtree: true, characterData: true });
    const placement = new MutationObserver(measure);
    if (positioner) placement.observe(positioner, { attributes: true, attributeFilter: ["style"] });
    menu.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    observe();
    return () => {
      menu.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
      resize.disconnect();
      mutation.disconnect();
      placement.disconnect();
    };
  }, []);

  return (
    <span ref={anchor} aria-hidden className="pointer-events-none sticky bottom-1 z-10 block h-0">
      <span
        data-slot="menu-scroll-cue"
        hidden={!moreBelow}
        className="absolute bottom-0 right-0 grid size-5 place-items-center rounded-full border border-border bg-popover text-popover-foreground shadow-md">
        <ChevronDown size={14} />
      </span>
    </span>
  );
}
