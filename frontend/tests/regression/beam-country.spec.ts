import { expect, test } from "./test";

test("country search keeps focus while typing and supports keyboard selection and reopening", async ({ page }) => {
  await page.goto("/tests/regression/beam.html?settings&cssPreferences");
  const trigger = page.getByRole("button", { name: "Beam weather country" });
  await trigger.click();
  const search = page.getByRole("combobox", { name: "Search countries" });
  await expect(search).toBeFocused();
  const before = await page.getByRole("listbox").evaluate((list) => list.clientHeight);
  // Pauses between letters must not reset the search as select typeahead does.
  await search.pressSequentially("united kingdom", { delay: 120 });
  await expect(search).toHaveValue("united kingdom");
  await expect(search).toBeFocused();
  await expect(page.getByRole("option")).toHaveCount(1);
  const after = await page.getByRole("listbox").evaluate((list) => list.clientHeight);
  expect(after).toBe(before);
  await search.press("ArrowDown");
  await search.press("Enter");
  await expect(trigger).toHaveText("United Kingdom");
  await expect(trigger).toBeFocused();
  await trigger.press("Enter");
  await expect(search).toHaveValue("");
  await expect(page.getByRole("option", { name: "Australia", exact: true })).toBeVisible();
  await search.fill("no-such-country");
  await expect(page.getByText("No countries found.")).toBeVisible();
  await search.press("Escape");
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveText("United Kingdom");
});

test("country search accepts country codes and only clears the city when the country changes", async ({ page }) => {
  await page.route("**/api/v1/instance/beam-locations**", (route) => route.fulfill({ json: { locations: [] } }));
  await page.goto("/tests/regression/beam.html?settings&cssPreferences");
  const city = page.getByRole("textbox", { name: "City" });
  const trigger = page.getByRole("button", { name: "Beam weather country" });
  const search = page.getByRole("combobox", { name: "Search countries" });
  await city.fill("Perth");
  await trigger.click();
  await search.fill("AU");
  await page.getByRole("option", { name: "Australia", exact: true }).click();
  await expect(city).toHaveValue("Perth");
  await trigger.click();
  await search.fill("DE");
  await page.getByRole("option", { name: "Germany", exact: true }).click();
  await expect(trigger).toHaveText("Germany");
  await expect(city).toHaveValue("");
  await trigger.click();
  await search.fill("France");
  await page.getByText("Weather location", { exact: true }).click();
  await expect(search).toBeHidden();
  await expect(trigger).toHaveText("Germany");
});
