import { useEffect, useState } from "react";
import type { ISpellcheckLanguage } from "@refract-chat/sdk";

import { loadSpeller, type Speller } from "../lib/spellchecker";

/**
 * The spellchecker for `language` once its dictionary has loaded, or null
 * until then and while spellchecking is off.
 *
 * The dictionary is indexed in the spellcheck worker, off this thread; its
 * download still waits for the browser to be idle, rather than competing
 * with whatever the page is loading first.
 */
export function useSpeller(enabled: boolean, language: ISpellcheckLanguage): Speller | null {
  const [speller, setSpeller] = useState<Speller | null>(null);

  useEffect(() => {
    if (!enabled) return;

    let cancelled = false;
    const load = () => {
      loadSpeller(language).then(
        (loaded) => {
          if (!cancelled) setSpeller(loaded);
        },
        (error) => console.warn("couldn't load the spelling dictionary", error),
      );
    };

    if (typeof window.requestIdleCallback === "function") {
      const idle = window.requestIdleCallback(load, { timeout: 2000 });
      return () => {
        cancelled = true;
        window.cancelIdleCallback(idle);
      };
    }

    const timer = window.setTimeout(load, 200);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [enabled, language]);

  // a dictionary for another language, or one loaded before spellchecking was
  // turned off, is never used
  return enabled && speller?.language === language ? speller : null;
}
