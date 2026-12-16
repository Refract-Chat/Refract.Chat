import { useLayoutEffect, useRef, useState } from "react";

type Divider = { left: number; top: number; color: string; width: number };

/** Continue visible column borders through the reserved bottom dock space. */
export function FusionDockDividers() {
  const overlay = useRef<HTMLDivElement>(null);
  const [dividers, setDividers] = useState<Divider[]>([]);

  useLayoutEffect(() => {
    const workspace = overlay.current?.parentElement;
    if (!workspace) return;
    let frame = 0;
    const selectors = ".shell-channel-sidebar, .shell-conversation-sidebar, [data-shell-divider]";
    const measure = () => {
      frame = 0;
      const bounds = workspace.getBoundingClientRect();
      const reserve = parseFloat(getComputedStyle(workspace).paddingBottom);
      const next: Divider[] = [];
      if (reserve > 0) {
        workspace.querySelectorAll<HTMLElement>(selectors).forEach((element) => {
          const rect = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          const right = element.matches(".shell-channel-sidebar, .shell-conversation-sidebar");
          const width = parseFloat(right ? style.borderRightWidth : style.borderLeftWidth);
          const columnBottom =
            element.closest(".shell-panes")?.getBoundingClientRect().bottom ?? bounds.bottom - reserve;
          // A stacked pane above the bottom row must not project its border down.
          if (width <= 0 || rect.width < 1 || Math.abs(rect.bottom - columnBottom) > 2) return;
          next.push({
            left: (right ? rect.right - width : rect.left) - bounds.left,
            top: rect.bottom - bounds.top,
            color: right ? style.borderRightColor : style.borderLeftColor,
            width,
          });
        });
      }
      setDividers((previous) => (JSON.stringify(previous) === JSON.stringify(next) ? previous : next));
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(schedule);
    const observeColumns = () => {
      resize.disconnect();
      resize.observe(workspace);
      workspace
        .querySelectorAll(`${selectors}, .shell-conversation-pane`)
        .forEach((element) => resize.observe(element));
      schedule();
    };
    const mutations = new MutationObserver((records) => {
      if (records.every((record) => overlay.current?.contains(record.target))) return;
      observeColumns();
    });
    mutations.observe(workspace, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["class", "aria-hidden"],
    });
    window.addEventListener("shell-dock-layout-change", schedule);
    workspace.addEventListener("scroll", schedule, true);
    observeColumns();
    return () => {
      cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener("shell-dock-layout-change", schedule);
      workspace.removeEventListener("scroll", schedule, true);
    };
  }, []);

  return (
    <div ref={overlay} className="shell-dock-dividers" aria-hidden="true">
      {dividers.map((divider, index) => (
        <i
          key={index}
          style={{ left: divider.left, top: divider.top, width: divider.width, backgroundColor: divider.color }}
        />
      ))}
    </div>
  );
}
