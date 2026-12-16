import { expect, type Locator, type Page } from "./test";

/** Complete one native layout drag only after the UI accepts the intended drop. */
export async function dragLayoutItem(
  page: Page,
  source: Locator,
  target: Locator,
  {
    targetPosition,
    side,
    sourceIndicator = source,
    targetIndicator = target,
  }: {
    targetPosition: { x: number; y: number };
    side: "before" | "after";
    sourceIndicator?: Locator;
    targetIndicator?: Locator;
  },
) {
  // Cross the native drag threshold on the source before travelling to the
  // destination. Locator hovers also wait for animations and scroll into view.
  await source.hover({ position: { x: 12, y: 8 } });
  await page.mouse.down();
  await source.hover({ position: { x: 24, y: 8 } });
  await expect(sourceIndicator).toHaveAttribute("data-dragging", "true");

  // Entering a new target can deliver only dragenter. A second move supplies
  // dragover; dropping before it is accepted can silently leave the order alone.
  await target.hover({ position: targetPosition });
  await target.hover({ position: targetPosition });
  await expect(targetIndicator).toHaveAttribute("data-drop-side", side);
  await page.mouse.up();
}

/**
 * Carry a call's floating window (the call panel by its grip, or a stream's
 * or the activity's mini window) onto the target `pane` offers while one is
 * held, and let go once the target has lit up for it.
 */
export async function dropOnConversation(page: Page, handle: Locator, pane: Locator) {
  const start = (await handle.boundingBox())!;
  const from = { x: start.x + start.width / 2, y: start.y + start.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  // past the drag threshold, so the targets are offered
  await page.mouse.move(from.x - 24, from.y - 24, { steps: 4 });
  const target = pane.locator("[data-call-drop-target]");
  await expect(target).toBeVisible();
  const box = (await target.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  await expect(target).toHaveAttribute("data-over", "true");
  await page.mouse.up();
  await expect(page.locator("[data-call-drop-target]")).toHaveCount(0);
}
