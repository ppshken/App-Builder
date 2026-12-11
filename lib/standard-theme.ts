import {DEFAULT_SETTINGS, type AppSettings} from "./app-settings";
import {pwaApplication} from "./pwa";

export type BuilderThemeMode = "light" | "dark";
export const BUILDER_THEME_COOKIE = "nocode_builder_mode";
export const BUILDER_THEME_STORAGE = "nocode:builder-mode";

export function normalizeBuilderMode(value: unknown): BuilderThemeMode {
  return value === "dark" ? "dark" : "light";
}

/** Shared Builder, launcher, and login appearance, independent of application settings. */
export const STANDARD_SETTINGS: AppSettings = {...DEFAULT_SETTINGS, mode:"light", color:"blue", font:"noto-sans-thai", font_weight:500};

function normalizePath(path: string) {
  return path.split("?")[0].replace(/\/$/, "") || "/";
}

export function isLoginPath(path: string) {
  const page = normalizePath(path);
  return page === "/login" || (!!pwaApplication(page) && page.endsWith("/login"));
}

export function isRuntimePath(path: string) {
  const page = normalizePath(path);
  return page === "/run" || (!!pwaApplication(page) && !page.endsWith("/login")) || page.startsWith("/public/");
}

export function usesStandardTheme(path: string) {
  return !isRuntimePath(path);
}

export function usesBuilderDarkMode(path: string) {
  return !isRuntimePath(path) && !isLoginPath(path);
}
