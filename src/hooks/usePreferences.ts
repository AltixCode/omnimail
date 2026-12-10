"use client";

import { useCallback, useEffect, useState } from "react";
import { apiJson, postJson, runAction } from "@/lib/client-actions";
import { DEFAULT_PREFERENCES, mergePreferences, type Preferences } from "@/lib/preferences";

const THEME_KEY = "omnimail_theme";

/** Applies the chosen theme to <html>, following the system when asked to. */
function useTheme(theme: Preferences["theme"], loaded: boolean) {
  useEffect(() => {
    const choice = loaded ? theme : ((localStorage.getItem(THEME_KEY) as Preferences["theme"]) ?? theme);
    if (loaded) localStorage.setItem(THEME_KEY, theme);
    const system = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => {
      const dark = choice === "dark" || (choice === "system" && system.matches);
      document.documentElement.dataset.theme = dark ? "dark" : "light";
    };
    apply();
    system.addEventListener("change", apply);
    return () => system.removeEventListener("change", apply);
  }, [theme, loaded]);
}

export function usePreferences(enabled: boolean) {
  const [preferences, setPreferences] = useState<Preferences>(DEFAULT_PREFERENCES);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    apiJson<{ preferences: Preferences }>("/api/settings/preferences")
      .then((res) => {
        setPreferences(res.preferences);
        setLoaded(true);
      })
      .catch(() => {}); // defaults stay usable
  }, [enabled]);

  useTheme(preferences.theme, loaded);

  const updatePreferences = useCallback((patch: Partial<Preferences>) => {
    setPreferences((current) => mergePreferences(current, patch));
    void runAction({
      label: "Save settings",
      success: null,
      run: () => postJson("/api/settings/preferences", patch, { method: "PUT" }),
    });
  }, []);

  return { preferences, updatePreferences };
}
