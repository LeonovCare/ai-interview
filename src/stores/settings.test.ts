import { afterEach, describe, expect, it } from "vitest";
import { useSettingsStore } from "@/stores/settings";

describe("interview language persistence", () => {
  const initial = useSettingsStore.getInitialState();

  afterEach(() => {
    useSettingsStore.setState(initial, true);
    useSettingsStore.persist.clearStorage();
  });

  it("keeps the interview languages independent from the UI after loading the overlay", async () => {
    const settings = useSettingsStore.getState();
    settings.setAppLanguage("ru");
    settings.setPrimaryLanguage("en-US");
    settings.setSecondaryLanguage("de-DE");
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState()).toMatchObject({
      primaryLanguage: "en-US", secondaryLanguage: "de-DE", appLanguage: "ru",
    });
  });

  it.each([
    ["fr-FR", "fr-FR", "fr-FR"],
    ["invalid", "unknown", "ru-RU"],
  ])("discards an invalid language pair %s / %s", async (primary, secondary, expected) => {
    localStorage.setItem("ai-interview-settings", JSON.stringify({
      state: { primaryLanguage: primary, secondaryLanguage: secondary },
      version: 0,
    }));
    await useSettingsStore.persist.rehydrate();
    expect(useSettingsStore.getState()).toMatchObject({
      primaryLanguage: expected, secondaryLanguage: "none",
    });
  });
});
