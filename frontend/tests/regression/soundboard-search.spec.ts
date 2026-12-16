import { expect, test, type Page } from "./test";

// a clip starts on the page's audio context without waiting for a first click
test.use({ launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] } });

/** A quiet tone as an 8-bit mono WAV, long enough to still be playing when a test stops it. */
function tone(seconds: number) {
  const rate = 8000;
  const samples = Buffer.alloc(rate * seconds, 0x80);
  for (let index = 0; index < samples.length; index++) samples[index] = index % 40 < 20 ? 0x88 : 0x78;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + samples.length, 4);
  header.write("WAVEfmt ", 8, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate, 28);
  header.writeUInt16LE(1, 32);
  header.writeUInt16LE(8, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(samples.length, 40);
  return Buffer.concat([header, samples]);
}

const category = (id: number, name: string) => ({ id, guid: `category-${id}`, serverId: 1, name });
const sound = (id: number, name: string, categoryId: number | null) => ({
  id,
  name,
  categoryId,
  serverId: 1,
  emoji: null,
  volume: 80,
  durationMs: 1000,
  url: "/sound.wav",
  createdBy: null,
  createdAt: null,
});
const board = {
  success: true,
  categories: [category(1, "Reactions"), category(2, "Entrances"), category(3, "Empty")],
  sounds: [sound(1, "Airhorn", 1), sound(2, "Applause", 1), sound(3, "Welcome", 2), sound(4, "Chime", null)],
};

async function open(page: Page) {
  await page.route("**/api/v1/soundboard/server/1", (route) => route.fulfill({ json: board }));
  await page.goto("/tests/regression/soundboard-picker.html");
  await page.getByRole("button", { name: "Open soundboard", exact: true }).click();
  await expect(page.getByRole("button", { name: "Play Airhorn", exact: true })).toBeVisible();
}

test("soundboard search focuses on every opening and searches names and categories", async ({ page }) => {
  await open(page);
  const search = page.getByRole("textbox", { name: "Search soundboard", exact: true });
  await expect(search).toBeFocused();
  await search.fill("aIRH");
  await expect(page.getByRole("button", { name: "Play Airhorn", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Play Welcome", exact: true })).toHaveCount(0);
  await search.fill("reactIONs");
  await expect(page.getByRole("button", { name: "Play Applause", exact: true })).toBeVisible();
  await search.fill("missing sound");
  await expect(page.getByText("No sounds match your search.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Clear sound search", exact: true }).click();
  await expect(search).toBeFocused();
  await expect(page.getByRole("button", { name: "Play Chime", exact: true })).toBeVisible();
  await search.fill("welcome");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Open soundboard", exact: true }).click();
  await expect(search).toBeFocused();
  await expect(search).toHaveValue("");
});

test("categories collapse independently and searching reveals matches without losing collapsed state", async ({
  page,
}) => {
  await open(page);
  const reactions = page.getByRole("button", { name: "Reactions 2", exact: true });
  await reactions.click();
  await expect(reactions).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "Play Airhorn", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Play Welcome", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Empty 0", exact: true })).toHaveCount(0);
  const search = page.getByRole("textbox", { name: "Search soundboard", exact: true });
  await search.fill("Airhorn");
  await expect(page.getByRole("button", { name: "Play Airhorn", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Use Airhorn as your entrance sound", exact: true }).click();
  // The fixture preference store updates in place; the next filter reads that saved choice.
  await search.fill("airh");
  await expect(
    page.getByRole("button", { name: "Stop using Airhorn as your entrance sound", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await search.fill("");
  await expect(reactions).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("button", { name: "Play Airhorn", exact: true })).toHaveCount(0);
  await page.evaluate(() =>
    (window as any).soundboardPicker.deliver("server:soundboard:updated", {
      serverId: 1,
      categories: [],
      sounds: [{ id: 1, serverId: 1, name: "Airhorn", categoryId: null, emoji: null }],
    }),
  );
  await expect(page.getByRole("button", { name: "Uncategorized 1", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Play Airhorn", exact: true })).toBeVisible();
});

test("the sound that is playing is its own stop button, and stopping it leaves the others alone", async ({ page }) => {
  await page.route("**/sound.wav", (route) => route.fulfill({ contentType: "audio/wav", body: tone(20) }));
  await open(page);
  const airhorn = page.getByRole("button", { name: "Play Airhorn", exact: true });
  await expect(airhorn).toBeDisabled();
  await page.evaluate(() => (window as any).soundboardPicker.joinCall());
  await airhorn.click();
  const stop = page.getByRole("button", { name: "Stop Airhorn", exact: true });
  await expect(stop).toBeVisible();
  await expect(airhorn).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Play Applause", exact: true })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await stop.click();
  await expect(airhorn).toBeEnabled();
  await expect(page.getByRole("button", { name: /^Stop/ })).toHaveCount(0);
});
