import { expect, openEarlyInTheDay, test, type Page } from "./test";

test.use({ viewport: { width: 1280, height: 960 }, timezoneId: "Australia/Perth" });
test.beforeEach(async ({ page }) => {
  await openEarlyInTheDay(page);
  await page.route("**/api/**", (route) => route.abort());
});

async function open(page: Page) {
  await page.goto("/tests/regression/calendar.html?cssPreferences");
  await page.getByRole("button", { name: "Create event", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create event", exact: true });
  await dialog.getByLabel(/^Name/).fill("Banner event");
  await dialog.getByLabel("All day", { exact: true }).check();
  const bytes = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 200;
    canvas.height = 100;
    const context = canvas.getContext("2d")!;
    context.fillStyle = "#205070";
    context.fillRect(0, 0, 200, 100);
    context.fillStyle = "#c0aa50";
    context.fillRect(120, 10, 60, 80);
    return Array.from(atob(canvas.toDataURL("image/png").split(",")[1]), (character) => character.charCodeAt(0));
  });
  return { dialog, bytes };
}

for (const method of ["choose", "drop", "paste"] as const) {
  test(`${method} banner opens positioning before upload and supports zooming out with padding`, async ({ page }) => {
    const { dialog, bytes } = await open(page);
    const zone = dialog.getByRole("group", { name: "Event banner", exact: true });
    await expect(zone).toBeVisible();
    expect((await zone.boundingBox())!.y).toBeLessThan((await dialog.getByLabel(/^Name/).boundingBox())!.y);
    if (method === "choose") {
      const chooser = page.waitForEvent("filechooser");
      await zone.getByRole("button", { name: "Choose image", exact: true }).click();
      await (await chooser).setFiles({ name: "banner.png", mimeType: "image/png", buffer: Buffer.from(bytes) });
    } else {
      await zone.focus();
      await zone.evaluate(
        (element, input) => {
          const transfer = new DataTransfer();
          transfer.items.add(new File([new Uint8Array(input.bytes)], "banner.png", { type: "image/png" }));
          element.dispatchEvent(
            input.method === "paste"
              ? new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true })
              : new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true }),
          );
        },
        { method, bytes },
      );
    }
    const crop = page.getByRole("dialog", { name: "Position event banner", exact: true });
    await expect(crop).toBeVisible();
    expect(
      await page.evaluate(
        () => (window as any).calendarFixture.calls.filter((call: any) => call.method === "mediaUpload").length,
      ),
    ).toBe(0);
    await expect(crop.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();
    await crop.getByRole("button", { name: "Fit image", exact: true }).click();
    await crop.getByRole("slider", { name: "Zoom", exact: true }).press("Home");
    await crop.getByRole("application", { name: /Picture position/ }).press("ArrowLeft");
    await crop.getByRole("button", { name: "Apply", exact: true }).click();
    // The uploaded banner is not served until the event is saved, so the form
    // shows the framed picture it already holds rather than a broken image.
    const preview = dialog.getByAltText("Event banner preview", { exact: true });
    await expect(preview).toBeVisible();
    await expect(preview).toHaveAttribute("src", /^blob:/);
    await expect
      .poll(() => preview.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0))
      .toBe(true);
    await expect(dialog.getByText("Banner ready", { exact: true })).toBeVisible();
    const upload = await page.evaluate(
      () => (window as any).calendarFixture.calls.find((call: any) => call.method === "mediaUpload").args[0],
    );
    expect(upload.filename).toBe("banner.png");
    expect(upload.mediaType).toBe("server_banner");
    expect(upload.crop.x).toBeLessThan(0);
    expect(upload.crop.y).toBeLessThan(0);
    expect(upload.crop.width).toBeGreaterThan(200);
    expect(upload.crop.height).toBeGreaterThan(100);
    await dialog.getByRole("button", { name: "Create event", exact: true }).click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as any).calendarFixture.calls.filter((call: any) => call.method === "create").length,
        ),
      )
      .toBe(1);
    expect(
      await page.evaluate(
        () => (window as any).calendarFixture.calls.find((call: any) => call.method === "create").args[0].banner,
      ),
    ).toBe(501);
  });
}

test("cancelled positioning does not upload, and removing a chosen banner saves no banner", async ({ page }) => {
  const { dialog, bytes } = await open(page);
  const input = dialog.getByLabel("Choose event banner image", { exact: true });
  await input.setInputFiles({ name: "banner.png", mimeType: "image/png", buffer: Buffer.from(bytes) });
  await page
    .getByRole("dialog", { name: "Position event banner", exact: true })
    .getByRole("button", { name: "Cancel", exact: true })
    .click();
  expect(
    await page.evaluate(
      () => (window as any).calendarFixture.calls.filter((call: any) => call.method === "mediaUpload").length,
    ),
  ).toBe(0);
  await input.setInputFiles({ name: "banner.png", mimeType: "image/png", buffer: Buffer.from(bytes) });
  await page
    .getByRole("dialog", { name: "Position event banner", exact: true })
    .getByRole("button", { name: "Apply", exact: true })
    .click();
  await expect(dialog.getByAltText("Event banner preview", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Remove banner", exact: true }).click();
  await expect(dialog.getByAltText("Event banner preview", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Create event", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as any).calendarFixture.calls.filter((call: any) => call.method === "create").length),
    )
    .toBe(1);
  expect(
    await page.evaluate(
      () => (window as any).calendarFixture.calls.find((call: any) => call.method === "create").args[0].banner,
    ),
  ).toBeNull();
});

test("cancelling while the crop preview is encoding cannot upload the cancelled banner", async ({ page }) => {
  const { dialog, bytes } = await open(page);
  await dialog
    .getByLabel("Choose event banner image", { exact: true })
    .setInputFiles({ name: "banner.png", mimeType: "image/png", buffer: Buffer.from(bytes) });
  const crop = page.getByRole("dialog", { name: "Position event banner", exact: true });
  await expect(crop.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();
  await page.evaluate(() => {
    const original = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = function (callback, type, quality) {
      original.call(
        this,
        (blob) => {
          (window as any).releaseCalendarCrop = () => callback(blob);
        },
        type,
        quality,
      );
    };
  });
  await crop.getByRole("button", { name: "Apply", exact: true }).click();
  await expect.poll(() => page.evaluate(() => typeof (window as any).releaseCalendarCrop)).toBe("function");
  await crop.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.evaluate(async () => {
    (window as any).releaseCalendarCrop();
    await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  await expect(dialog.getByAltText("Event banner preview", { exact: true })).toHaveCount(0);
  expect(
    await page.evaluate(
      () => (window as any).calendarFixture.calls.filter((call: any) => call.method === "mediaUpload").length,
    ),
  ).toBe(0);
});

const calls = (page: Page, method: string) =>
  page.evaluate(
    (name) => (window as any).calendarFixture.calls.filter((call: any) => call.method === name).length,
    method,
  );

test("turning a banner sends its rotation with the crop and previews it turned", async ({ page }) => {
  const { dialog, bytes } = await open(page);
  await dialog
    .getByLabel("Choose event banner image", { exact: true })
    .setInputFiles({ name: "banner.png", mimeType: "image/png", buffer: Buffer.from(bytes) });
  const crop = page.getByRole("dialog", { name: "Position event banner", exact: true });
  await expect(crop.getByRole("button", { name: "Apply", exact: true })).toBeEnabled();
  await crop.getByRole("button", { name: "Rotate a quarter turn right", exact: true }).click();
  await crop.getByRole("button", { name: "Fit image", exact: true }).click();
  await crop.getByRole("button", { name: "Apply", exact: true }).click();
  const preview = dialog.getByAltText("Event banner preview", { exact: true });
  await expect
    .poll(() => preview.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0))
    .toBe(true);
  // the 200×100 picture stands upright in the middle of a 3:1 frame, with space either side
  expect(
    await page.evaluate(
      () => (window as any).calendarFixture.calls.find((call: any) => call.method === "mediaUpload").args[0].crop,
    ),
  ).toEqual({ x: -250, y: 0, width: 600, height: 200, rotation: 90 });
  const colours = await preview.evaluate(async (image: HTMLImageElement) => {
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d")!;
    context.drawImage(image, 0, 0);
    const at = (x: number, y: number) =>
      Array.from(context.getImageData(Math.round(canvas.width * x), Math.round(canvas.height * y), 1, 1).data);
    return { left: at(0.1, 0.5), top: at(0.5, 0.2), bottom: at(0.5, 0.8) };
  });
  expect(colours.left[3]).toBe(0);
  // clockwise, the picture's plain left end is now its top, and its gold block is in the lower part
  expect(colours.top).toEqual([32, 80, 112, 255]);
  expect(colours.bottom).toEqual([192, 170, 80, 255]);
});

test("closing a changed event form asks first: keeping it keeps what was entered, discarding saves nothing", async ({
  page,
}) => {
  await page.goto("/tests/regression/calendar.html?cssPreferences");
  await page.getByRole("button", { name: "Create event", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create event", exact: true });
  const confirm = page.getByRole("dialog", { name: "Discard this event?", exact: true });

  // nothing entered yet: there is nothing to lose, so it just closes
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "Create event", exact: true }).click();
  await dialog.getByLabel(/^Name/).fill("Quiz night");
  for (const leave of [
    () => page.keyboard.press("Escape"),
    () => page.mouse.click(8, 8),
    () => dialog.getByRole("button", { name: "Close", exact: true }).click(),
    () => dialog.getByRole("button", { name: "Cancel", exact: true }).click(),
  ]) {
    await leave();
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(confirm).toHaveCount(0);
    await expect(dialog.getByLabel(/^Name/)).toHaveValue("Quiz night");
  }

  // a click outside the question is not an answer to it: the form stays
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(confirm).toBeVisible();
  await page.mouse.click(8, 8);
  await expect(confirm).toHaveCount(0);
  await expect(dialog.getByLabel(/^Name/)).toHaveValue("Quiz night");

  // typing a name and taking it out again leaves nothing to ask about
  await dialog.getByLabel(/^Name/).fill("");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "Create event", exact: true }).click();
  await dialog.getByLabel("Description", { exact: true }).fill("Bring a team");
  await page.keyboard.press("Escape");
  await confirm.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
  expect(await calls(page, "create")).toBe(0);
  // the next form starts empty
  await page.getByRole("button", { name: "Create event", exact: true }).click();
  await expect(dialog.getByLabel("Description", { exact: true })).toHaveValue("");
});

test("an edited event asks before closing, and an unedited one does not", async ({ page }) => {
  await page.goto("/tests/regression/calendar.html?cssPreferences");
  await page.getByRole("button", { name: /Morning gaming/ }).click();
  await page.getByRole("button", { name: "Edit event", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit event", exact: true });
  await expect(dialog.getByLabel(/^Name/)).toHaveValue("Morning gaming");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  await page.getByRole("button", { name: "Edit event", exact: true }).click();
  await dialog.getByLabel("End time", { exact: true }).fill("12:30");
  await page.mouse.click(8, 8);
  const confirm = page.getByRole("dialog", { name: "Discard your changes?", exact: true });
  await expect(confirm).toContainText("have not been saved");
  await confirm.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(await calls(page, "update")).toBe(0);
});

test("discarding the form, or cancelling the upload, stops a banner still uploading", async ({ page }) => {
  const { dialog, bytes } = await open(page);
  const choose = async () => {
    await dialog
      .getByLabel("Choose event banner image", { exact: true })
      .setInputFiles({ name: "banner.png", mimeType: "image/png", buffer: Buffer.from(bytes) });
    await page
      .getByRole("dialog", { name: "Position event banner", exact: true })
      .getByRole("button", { name: "Apply", exact: true })
      .click();
    await expect(dialog.getByText("Uploading banner…", { exact: true })).toBeVisible();
  };
  await page.evaluate(() => (window as any).calendarFixture.holdUpload());

  await choose();
  await dialog.getByRole("button", { name: "Cancel upload", exact: true }).click();
  await expect.poll(() => calls(page, "mediaUploadAborted")).toBe(1);
  // cancelling is the person's own choice, not an error to report
  await expect(dialog.getByText("Uploading banner…", { exact: true })).toHaveCount(0);
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByAltText("Event banner preview", { exact: true })).toHaveCount(0);

  await choose();
  await page.keyboard.press("Escape");
  const confirm = page.getByRole("dialog", { name: "Discard this event?", exact: true });
  await expect(confirm).toContainText("banner still uploading will be cancelled");
  await confirm.getByRole("button", { name: "Discard", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => calls(page, "mediaUploadAborted")).toBe(2);
  await page.evaluate(() => (window as any).calendarFixture.releaseUpload());
  expect(await calls(page, "create")).toBe(0);
});
