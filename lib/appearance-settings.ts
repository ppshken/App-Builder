import { ICON_CATALOG } from "./icons";
import { iconImageUrl } from "./media-settings";

export type LoginBrandingSettings = {
  layout: "centered" | "split";
  title: string;
  subtitle: string;
  footer: string;
  logo_url: string;
  cover_url: string;
  show_app_icon: boolean;
};

export type ThemeStudioSettings = {
  preset: "default" | "minimal" | "corporate" | "daylight" | "warm";
  radius: "sharp" | "medium" | "rounded";
  surface: "flat" | "bordered" | "elevated";
  header_style: "plain" | "accent" | "glass";
  sidebar_style: "light" | "dark" | "tinted";
};

export type AnnouncementSettings = {
  enabled: boolean;
  text: string;
  tone: "info" | "warning" | "danger" | "success";
  start_at: string;
  end_at: string;
  dismissible: boolean;
};

export type EmptyAndLoadingSettings = {
  empty_title: string;
  empty_subtitle: string;
  empty_icon: string;
  loading_variant: "default" | "skeleton" | "top_bar" | "brand";
};

export type QuickActionShortcut = {
  label: string;
  view: string;
  icon: string;
};

export type WelcomeBannerSettings = {
  enabled: boolean;
  greeting: string;
  subtitle: string;
  show_date: boolean;
  quick_actions: QuickActionShortcut[];
};

export type ChromeStyleSettings = {
  sidebar_brand_enabled: boolean;
  sidebar_brand_subtitle: string;
  menu_active_style: "default" | "pill" | "left_bar" | "soft";
  fab_style: "circle" | "pill";
  fab_label: string;
};

export type AppearanceStudioSettings = {
  login: LoginBrandingSettings;
  theme: ThemeStudioSettings;
  announcement: AnnouncementSettings;
  empty_state: EmptyAndLoadingSettings;
  welcome?: WelcomeBannerSettings;
  chrome?: ChromeStyleSettings;
};

export const DEFAULT_APPEARANCE: AppearanceStudioSettings = {
  login: {
    layout: "centered",
    title: "",
    subtitle: "",
    footer: "",
    logo_url: "",
    cover_url: "",
    show_app_icon: true,
  },
  theme: {
    preset: "default",
    radius: "medium",
    surface: "bordered",
    header_style: "plain",
    sidebar_style: "light",
  },
  announcement: {
    enabled: false,
    text: "",
    tone: "info",
    start_at: "",
    end_at: "",
    dismissible: true,
  },
  empty_state: {
    empty_title: "",
    empty_subtitle: "",
    empty_icon: "table",
    loading_variant: "default",
  },
  welcome: {
    enabled: false,
    greeting: "สวัสดี {user}",
    subtitle: "",
    show_date: true,
    quick_actions: [],
  },
  chrome: {
    sidebar_brand_enabled: true,
    sidebar_brand_subtitle: "",
    menu_active_style: "default",
    fab_style: "circle",
    fab_label: "เพิ่มข้อมูล",
  },
};

export const THEME_PRESETS: Array<{
  id: ThemeStudioSettings["preset"];
  label: string;
  description: string;
  theme: ThemeStudioSettings;
}> = [
  {
    id: "default",
    label: "มาตรฐานระบบ",
    description: "สมดุล อ่านง่าย เหมาะกับทุกงาน",
    theme: { preset: "default", radius: "medium", surface: "bordered", header_style: "plain", sidebar_style: "light" },
  },
  {
    id: "minimal",
    label: "Clean Minimal",
    description: "เรียบสะอาด ขอบบาง ไม่มีเงา",
    theme: { preset: "minimal", radius: "sharp", surface: "flat", header_style: "plain", sidebar_style: "light" },
  },
  {
    id: "corporate",
    label: "Corporate Dark Menu",
    description: "แถบเมนูเข้มระดับองค์กร ดูน่าเชื่อถือ",
    theme: { preset: "corporate", radius: "medium", surface: "bordered", header_style: "plain", sidebar_style: "dark" },
  },
  {
    id: "daylight",
    label: "Soft Daylight",
    description: "โค้งมน เงานุ่ม หัวสีธีมเด่นชัด",
    theme: { preset: "daylight", radius: "rounded", surface: "elevated", header_style: "accent", sidebar_style: "tinted" },
  },
  {
    id: "warm",
    label: "Warm Neutral",
    description: "โทนอบอุ่น สบายตา หัวโปร่งแสง",
    theme: { preset: "warm", radius: "rounded", surface: "bordered", header_style: "glass", sidebar_style: "light" },
  },
];

function safeDateStr(val: unknown): string {
  if (typeof val !== "string") return "";
  const s = val.trim();
  if (!s) return "";
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : "";
}

export function validateAppearance(raw: unknown): AppearanceStudioSettings {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_APPEARANCE;
  const obj = raw as Record<string, unknown>;

  const rawLogin = (obj.login && typeof obj.login === "object" ? obj.login : {}) as Record<string, unknown>;
  const login: LoginBrandingSettings = {
    layout: rawLogin.layout === "split" ? "split" : "centered",
    title: typeof rawLogin.title === "string" ? rawLogin.title.trim().slice(0, 100) : "",
    subtitle: typeof rawLogin.subtitle === "string" ? rawLogin.subtitle.trim().slice(0, 200) : "",
    footer: typeof rawLogin.footer === "string" ? rawLogin.footer.trim().slice(0, 160) : "",
    logo_url: typeof rawLogin.logo_url === "string" && rawLogin.logo_url.trim() ? iconImageUrl(rawLogin.logo_url) : "",
    cover_url: typeof rawLogin.cover_url === "string" && rawLogin.cover_url.trim() ? iconImageUrl(rawLogin.cover_url) : "",
    show_app_icon: rawLogin.show_app_icon !== false,
  };

  const rawTheme = (obj.theme && typeof obj.theme === "object" ? obj.theme : {}) as Record<string, unknown>;
  const theme: ThemeStudioSettings = {
    preset: (["default", "minimal", "corporate", "daylight", "warm"] as const).includes(rawTheme.preset as never)
      ? (rawTheme.preset as ThemeStudioSettings["preset"])
      : "default",
    radius: (["sharp", "medium", "rounded"] as const).includes(rawTheme.radius as never)
      ? (rawTheme.radius as ThemeStudioSettings["radius"])
      : "medium",
    surface: (["flat", "bordered", "elevated"] as const).includes(rawTheme.surface as never)
      ? (rawTheme.surface as ThemeStudioSettings["surface"])
      : "bordered",
    header_style: (["plain", "accent", "glass"] as const).includes(rawTheme.header_style as never)
      ? (rawTheme.header_style as ThemeStudioSettings["header_style"])
      : "plain",
    sidebar_style: (["light", "dark", "tinted"] as const).includes(rawTheme.sidebar_style as never)
      ? (rawTheme.sidebar_style as ThemeStudioSettings["sidebar_style"])
      : "light",
  };

  const rawAnn = (obj.announcement && typeof obj.announcement === "object" ? obj.announcement : {}) as Record<string, unknown>;
  const announcement: AnnouncementSettings = {
    enabled: rawAnn.enabled === true,
    text: typeof rawAnn.text === "string" ? rawAnn.text.trim().slice(0, 300) : "",
    tone: (["info", "warning", "danger", "success"] as const).includes(rawAnn.tone as never)
      ? (rawAnn.tone as AnnouncementSettings["tone"])
      : "info",
    start_at: safeDateStr(rawAnn.start_at),
    end_at: safeDateStr(rawAnn.end_at),
    dismissible: rawAnn.dismissible !== false,
  };

  const rawEmpty = (obj.empty_state && typeof obj.empty_state === "object" ? obj.empty_state : {}) as Record<string, unknown>;
  const iconCandidate = typeof rawEmpty.empty_icon === "string" ? rawEmpty.empty_icon : "";
  const empty_state: EmptyAndLoadingSettings = {
    empty_title: typeof rawEmpty.empty_title === "string" ? rawEmpty.empty_title.trim().slice(0, 100) : "",
    empty_subtitle: typeof rawEmpty.empty_subtitle === "string" ? rawEmpty.empty_subtitle.trim().slice(0, 200) : "",
    empty_icon: ICON_CATALOG.some((i) => i.name === iconCandidate) ? iconCandidate : "table",
    loading_variant: (["default", "skeleton", "top_bar", "brand"] as const).includes(rawEmpty.loading_variant as never)
      ? (rawEmpty.loading_variant as EmptyAndLoadingSettings["loading_variant"])
      : "default",
  };

  const rawWelcome = (obj.welcome && typeof obj.welcome === "object" ? obj.welcome : {}) as Record<string, unknown>;
  const rawActions = Array.isArray(rawWelcome.quick_actions) ? rawWelcome.quick_actions : [];
  const quick_actions: QuickActionShortcut[] = rawActions
    .slice(0, 6)
    .map((item) => {
      const a = (item && typeof item === "object" ? item : {}) as Record<string, unknown>;
      const iconVal = typeof a.icon === "string" ? a.icon : "";
      return {
        label: typeof a.label === "string" ? a.label.trim().slice(0, 60) : "",
        view: typeof a.view === "string" && /^[a-z][a-z0-9_]{0,40}$/.test(a.view) ? a.view : "",
        icon: ICON_CATALOG.some((i) => i.name === iconVal) ? iconVal : "plus",
      };
    })
    .filter((a) => a.label && a.view);
  const welcome: WelcomeBannerSettings = {
    enabled: rawWelcome.enabled === true,
    greeting: typeof rawWelcome.greeting === "string" ? rawWelcome.greeting.trim().slice(0, 120) : "สวัสดี {user}",
    subtitle: typeof rawWelcome.subtitle === "string" ? rawWelcome.subtitle.trim().slice(0, 200) : "",
    show_date: rawWelcome.show_date !== false,
    quick_actions,
  };

  const rawChrome = (obj.chrome && typeof obj.chrome === "object" ? obj.chrome : {}) as Record<string, unknown>;
  const chrome: ChromeStyleSettings = {
    sidebar_brand_enabled: rawChrome.sidebar_brand_enabled !== false,
    sidebar_brand_subtitle: typeof rawChrome.sidebar_brand_subtitle === "string" ? rawChrome.sidebar_brand_subtitle.trim().slice(0, 100) : "",
    menu_active_style: (["default", "pill", "left_bar", "soft"] as const).includes(rawChrome.menu_active_style as never)
      ? (rawChrome.menu_active_style as ChromeStyleSettings["menu_active_style"])
      : "default",
    fab_style: rawChrome.fab_style === "pill" ? "pill" : "circle",
    fab_label: typeof rawChrome.fab_label === "string" ? rawChrome.fab_label.trim().slice(0, 40) : "เพิ่มข้อมูล",
  };

  return { login, theme, announcement, empty_state, welcome, chrome };
}

export function isAnnouncementActive(ann?: AnnouncementSettings, now = new Date()): boolean {
  if (!ann || !ann.enabled || !ann.text.trim()) return false;
  const today = now.toISOString().slice(0, 10);
  if (ann.start_at && today < ann.start_at) return false;
  if (ann.end_at && today > ann.end_at) return false;
  return true;
}
