"use client";
import { useRef, useState } from "react";
import type { AppSettings } from "@/lib/app-settings";
import {
  DEFAULT_APPEARANCE,
  THEME_PRESETS,
  type AnnouncementSettings,
  type AppearanceStudioSettings,
  type EmptyAndLoadingSettings,
  type LoginBrandingSettings,
  type QuickActionShortcut,
  type ThemeStudioSettings,
  type WelcomeBannerSettings,
} from "@/lib/appearance-settings";
import type { AppView } from "@/lib/views";
import { prepareImage } from "@/lib/image-upload";
import IconPicker from "./IconPicker";
import SearchSelect from "./SearchSelect";
import "./feature-panels.css";

type TabKey = "theme" | "welcome" | "login" | "announcement" | "empty";

export default function AppearanceStudioEditor({
  app,
  views = [],
  value,
  busy,
  onChange,
  onBusy,
  onError,
}: {
  app: AppSettings;
  views?: AppView[];
  value?: AppearanceStudioSettings;
  busy: boolean;
  onChange: (next: AppearanceStudioSettings) => void;
  onBusy: (b: boolean) => void;
  onError: (msg: string) => void;
}) {
  const [tab, setTab] = useState<TabKey>("theme");
  const logoFileRef = useRef<HTMLInputElement>(null);
  const coverFileRef = useRef<HTMLInputElement>(null);

  const cur: AppearanceStudioSettings = {
    login: { ...DEFAULT_APPEARANCE.login, ...(value?.login || {}) },
    theme: { ...DEFAULT_APPEARANCE.theme, ...(value?.theme || {}) },
    announcement: { ...DEFAULT_APPEARANCE.announcement, ...(value?.announcement || {}) },
    empty_state: { ...DEFAULT_APPEARANCE.empty_state, ...(value?.empty_state || {}) },
    welcome: { ...DEFAULT_APPEARANCE.welcome!, ...(value?.welcome || {}) },
  };

  const patchTheme = (p: Partial<ThemeStudioSettings>) => onChange({ ...cur, theme: { ...cur.theme, ...p } });
  const patchLogin = (p: Partial<LoginBrandingSettings>) => onChange({ ...cur, login: { ...cur.login, ...p } });
  const patchAnn = (p: Partial<AnnouncementSettings>) => onChange({ ...cur, announcement: { ...cur.announcement, ...p } });
  const patchEmpty = (p: Partial<EmptyAndLoadingSettings>) => onChange({ ...cur, empty_state: { ...cur.empty_state, ...p } });
  const patchWelcome = (p: Partial<WelcomeBannerSettings>) => onChange({ ...cur, welcome: { ...cur.welcome!, ...p } });
  const navigableViews = views.filter((v) => v.position !== "inline");

  async function uploadBrandingImage(file: File, target: "logo_url" | "cover_url") {
    onBusy(true);
    onError("");
    try {
      const body = new FormData();
      body.set("file", await prepareImage(file, app, target === "logo_url"));
      body.set("purpose", "app_icon");
      const r = await fetch("/api/images", { method: "POST", body });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || "อัปโหลดรูปไม่สำเร็จ");
      patchLogin({ [target]: j.url });
    } catch (e) {
      onError(e instanceof Error ? e.message : "อัปโหลดรูปไม่สำเร็จ");
    } finally {
      onBusy(false);
    }
  }

  return (
    <section
      className="panel appearance-studio-panel"
      aria-label="สตูดิโอตกแต่งระบบและแบรนด์"
      style={{ margin: "24px 0", padding: "20px 22px", display: "flex", flexDirection: "column", gap: 18 }}
    >
      <div className="fp-header" style={{ marginBottom: 0 }}>
        <div>
          <h2 style={{ margin: 0 }}>ตกแต่งระบบและแบรนด์ (Appearance Studio)</h2>
          <p className="hint" style={{ margin: "6px 0 0" }}>
            ปรับชุดธีม มุมโค้ง การ์ดต้อนรับ หน้าเข้าสู่ระบบ แบนเนอร์ประกาศ และหน้าจอเมื่อไม่มีข้อมูล
          </p>
        </div>
      </div>

      <div className="fp-tabs" role="tablist" aria-label="หมวดการตกแต่งระบบ" style={{ marginBottom: 4, gap: 4 }}>
        <button type="button" role="tab" aria-selected={tab === "theme"} onClick={() => setTab("theme")}>
          ธีมและพื้นผิว
        </button>
        <button type="button" role="tab" aria-selected={tab === "welcome"} onClick={() => setTab("welcome")}>
          การ์ดต้อนรับ & ปุ่มลัด {cur.welcome?.enabled ? "· เปิด" : ""}
        </button>
        <button type="button" role="tab" aria-selected={tab === "login"} onClick={() => setTab("login")}>
          หน้าเข้าสู่ระบบ (Login)
        </button>
        <button type="button" role="tab" aria-selected={tab === "announcement"} onClick={() => setTab("announcement")}>
          แบนเนอร์ประกาศ {cur.announcement.enabled ? "· เปิด" : ""}
        </button>
        <button type="button" role="tab" aria-selected={tab === "empty"} onClick={() => setTab("empty")}>
          หน้าว่างและการโหลด
        </button>
      </div>

      <fieldset disabled={busy} style={{ border: 0, padding: 0, margin: 0 }}>
        {tab === "theme" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
            <div>
              <strong style={{ fontSize: 13 }}>ชุดธีมสำเร็จรูป (Theme Presets)</strong>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))", gap: 12, marginTop: 10 }}>
                {THEME_PRESETS.map((p) => {
                  const active = cur.theme.preset === p.id;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => patchTheme(p.theme)}
                      style={{
                        textAlign: "left",
                        padding: "10px 12px",
                        borderRadius: 8,
                        border: active ? "1.5px solid var(--accent)" : "1px solid var(--line)",
                        background: "var(--panel)",
                        display: "flex",
                        flexDirection: "column",
                        gap: 3,
                      }}
                    >
                      <strong style={{ fontSize: 13 }}>{p.label}</strong>
                      <small style={{ color: "var(--mute)", fontSize: 11 }}>{p.description}</small>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="fp-grid-2">
              <div className="field">
                <label>ความโค้งมุมทั้งระบบ (Corner Radius)</label>
                <SearchSelect
                  aria-label="ความโค้งมุมทั้งระบบ"
                  value={cur.theme.radius}
                  onChange={(e) => patchTheme({ radius: e.target.value as ThemeStudioSettings["radius"] })}
                >
                  <option value="sharp">เหลี่ยมเรียบ (4px)</option>
                  <option value="medium">ปานกลางมาตรฐาน (10px)</option>
                  <option value="rounded">โค้งมนทันสมัย (16px)</option>
                </SearchSelect>
              </div>
              <div className="field">
                <label>สไตล์พื้นผิวการ์ดและตาราง</label>
                <SearchSelect
                  aria-label="สไตล์พื้นผิวการ์ด"
                  value={cur.theme.surface}
                  onChange={(e) => patchTheme({ surface: e.target.value as ThemeStudioSettings["surface"] })}
                >
                  <option value="flat">Flat · เรียบสนิทไม่มีเงา</option>
                  <option value="bordered">Bordered · ขอบบางชัดเจน</option>
                  <option value="elevated">Elevated · เงานุ่มมีมิติ</option>
                </SearchSelect>
              </div>
              <div className="field">
                <label>สไตล์แถบ Header ด้านบน</label>
                <SearchSelect
                  aria-label="สไตล์แถบ Header"
                  value={cur.theme.header_style}
                  onChange={(e) => patchTheme({ header_style: e.target.value as ThemeStudioSettings["header_style"] })}
                >
                  <option value="plain">ขาวเรียบมาตรฐาน</option>
                  <option value="accent">สีธีมหลัก (Brand Header)</option>
                  <option value="glass">โปร่งแสง (Frosted Glass)</option>
                </SearchSelect>
              </div>
              <div className="field">
                <label>สไตล์แถบเมนูด้านข้าง (Sidebar)</label>
                <SearchSelect
                  aria-label="สไตล์แถบเมนูด้านข้าง"
                  value={cur.theme.sidebar_style}
                  onChange={(e) => patchTheme({ sidebar_style: e.target.value as ThemeStudioSettings["sidebar_style"] })}
                >
                  <option value="light">สว่างเรียบมาตรฐาน</option>
                  <option value="dark">โทนเข้ม (Dark Corporate Sidebar)</option>
                  <option value="tinted">โทนอ่อนตามสีธีมหลัก</option>
                </SearchSelect>
              </div>
            </div>
          </div>
        )}

        {tab === "welcome" && cur.welcome && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            <label className="toggle-setting">
              <span>
                เปิดแสดงการ์ดต้อนรับและปุ่มลัดบนหน้าแรก
                <small>แสดงคำทักทายชื่อผู้ใช้ วันที่ปัจจุบัน และปุ่มลัดเข้าทำงานหลักในคลิกเดียว</small>
              </span>
              <input
                className="switch"
                type="checkbox"
                checked={cur.welcome.enabled}
                onChange={(e) => patchWelcome({ enabled: e.target.checked })}
              />
            </label>

            <div className="fp-grid-2">
              <div className="field">
                <label>ข้อความทักทาย (ใช้ {"{user}"} แทนชื่อผู้ใช้)</label>
                <input
                  maxLength={120}
                  placeholder="เช่น สวัสดี {user}"
                  value={cur.welcome.greeting}
                  onChange={(e) => patchWelcome({ greeting: e.target.value })}
                />
              </div>
              <div className="field">
                <label>คำอธิบายรอง</label>
                <input
                  maxLength={200}
                  placeholder="เช่น เลือกรายการด้านล่างเพื่อเริ่มงานประจำวัน"
                  value={cur.welcome.subtitle}
                  onChange={(e) => patchWelcome({ subtitle: e.target.value })}
                />
              </div>
            </div>

            <label className="toggle-setting">
              <span>แสดงวันที่ปัจจุบันบนการ์ดต้อนรับ</span>
              <input
                className="switch"
                type="checkbox"
                checked={cur.welcome.show_date}
                onChange={(e) => patchWelcome({ show_date: e.target.checked })}
              />
            </label>

            <div>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
                <strong style={{ fontSize: 13 }}>ปุ่มลัด (Quick Actions · สูงสุด 6 ปุ่ม)</strong>
                <button
                  type="button"
                  disabled={cur.welcome.quick_actions.length >= 6 || !navigableViews.length}
                  onClick={() => {
                    const first = navigableViews[0];
                    if (!first) return;
                    const next: QuickActionShortcut[] = [
                      ...cur.welcome!.quick_actions,
                      { label: first.label, view: first.name, icon: first.icon || "plus" },
                    ];
                    patchWelcome({ quick_actions: next });
                  }}
                >
                  + เพิ่มปุ่มลัด
                </button>
              </div>
              {cur.welcome.quick_actions.length === 0 ? (
                <p className="hint" style={{ margin: 0 }}>ยังไม่มีปุ่มลัด กด “+ เพิ่มปุ่มลัด” เพื่อเลือกหน้าที่ต้องการเข้าถึงด่วน</p>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {cur.welcome.quick_actions.map((qa, idx) => (
                    <div key={idx} className="fp-grid-3" style={{ alignItems: "end" }}>
                      <div className="field">
                        <label>ชื่อปุ่ม</label>
                        <input
                          maxLength={60}
                          value={qa.label}
                          onChange={(e) =>
                            patchWelcome({
                              quick_actions: cur.welcome!.quick_actions.map((item, j) =>
                                j === idx ? { ...item, label: e.target.value } : item
                              ),
                            })
                          }
                        />
                      </div>
                      <div className="field">
                        <label>เปิดหน้า (View)</label>
                        <SearchSelect
                          aria-label={`หน้าของปุ่มลัด ${idx + 1}`}
                          value={qa.view}
                          onChange={(e) =>
                            patchWelcome({
                              quick_actions: cur.welcome!.quick_actions.map((item, j) =>
                                j === idx ? { ...item, view: e.target.value } : item
                              ),
                            })
                          }
                        >
                          {navigableViews.map((v) => (
                            <option key={v.name} value={v.name}>
                              {v.label} ({v.kind})
                            </option>
                          ))}
                        </SearchSelect>
                      </div>
                      <div style={{ display: "flex", gap: 6 }}>
                        <button
                          type="button"
                          onClick={() =>
                            patchWelcome({
                              quick_actions: cur.welcome!.quick_actions.filter((_, j) => j !== idx),
                            })
                          }
                        >
                          ลบ
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "login" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div className="fp-grid-2">
              <div className="field">
                <label>รูปแบบหน้าจอเข้าสู่ระบบ</label>
                <SearchSelect
                  aria-label="รูปแบบหน้า Login"
                  value={cur.login.layout}
                  onChange={(e) => patchLogin({ layout: e.target.value as LoginBrandingSettings["layout"] })}
                >
                  <option value="centered">กึ่งกลางเรียบ (Centered Card)</option>
                  <option value="split">แบ่งครึ่งหน้าจอ (Split: ซ้ายภาพ · ขวาฟอร์ม)</option>
                </SearchSelect>
              </div>
              <div className="field">
                <label>หัวข้อต้อนรับหน้าเข้าสู่ระบบ</label>
                <input
                  maxLength={100}
                  placeholder={`เช่น เข้าสู่ระบบ ${app.name || ""}`}
                  value={cur.login.title}
                  onChange={(e) => patchLogin({ title: e.target.value })}
                />
              </div>
              <div className="field">
                <label>คำอธิบายสั้น / สโลแกน</label>
                <input
                  maxLength={200}
                  placeholder="เช่น ระบบบริหารจัดการและตรวจสภาพยานพาหนะ"
                  value={cur.login.subtitle}
                  onChange={(e) => patchLogin({ subtitle: e.target.value })}
                />
              </div>
              <div className="field">
                <label>ข้อความท้ายหน้า (Footer / ลิขสิทธิ์)</label>
                <input
                  maxLength={160}
                  placeholder="เช่น © 2026 ชื่อบริษัทของคุณ"
                  value={cur.login.footer}
                  onChange={(e) => patchLogin({ footer: e.target.value })}
                />
              </div>
            </div>

            <div className="fp-grid-2">
              <div className="field">
                <label>โลโก้หน้าเข้าสู่ระบบ (เว้นว่างเพื่อใช้ไอคอนแอป)</label>
                <div className="row">
                  <input
                    type="url"
                    maxLength={2000}
                    placeholder="https://... หรืออัปโหลดรูป"
                    value={cur.login.logo_url}
                    onChange={(e) => patchLogin({ logo_url: e.target.value })}
                  />
                  <button type="button" onClick={() => logoFileRef.current?.click()}>
                    อัปโหลด
                  </button>
                  {cur.login.logo_url && (
                    <button type="button" onClick={() => patchLogin({ logo_url: "" })}>
                      ล้าง
                    </button>
                  )}
                </div>
                <input
                  ref={logoFileRef}
                  type="file"
                  className="sr-only"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) uploadBrandingImage(f, "logo_url");
                  }}
                />
              </div>

              <div className="field">
                <label>ภาพพื้นหลัง / แบนเนอร์ด้านข้าง (Split Cover)</label>
                <div className="row">
                  <input
                    type="url"
                    maxLength={2000}
                    placeholder="https://... หรืออัปโหลดรูป"
                    value={cur.login.cover_url}
                    onChange={(e) => patchLogin({ cover_url: e.target.value })}
                  />
                  <button type="button" onClick={() => coverFileRef.current?.click()}>
                    อัปโหลด
                  </button>
                  {cur.login.cover_url && (
                    <button type="button" onClick={() => patchLogin({ cover_url: "" })}>
                      ล้าง
                    </button>
                  )}
                </div>
                <input
                  ref={coverFileRef}
                  type="file"
                  className="sr-only"
                  accept="image/png,image/jpeg,image/webp,image/gif"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    e.target.value = "";
                    if (f) uploadBrandingImage(f, "cover_url");
                  }}
                />
              </div>
            </div>

            <label className="toggle-setting">
              <span>
                แสดงไอคอน / โลโก้แอปบนหน้าเข้าสู่ระบบ
                <small>ปิดหากต้องการแสดงเฉพาะข้อความหัวข้อและช่องกรอกรหัสผ่าน</small>
              </span>
              <input
                className="switch"
                type="checkbox"
                checked={cur.login.show_app_icon}
                onChange={(e) => patchLogin({ show_app_icon: e.target.checked })}
              />
            </label>
          </div>
        )}

        {tab === "announcement" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <label className="toggle-setting">
              <span>
                เปิดแสดงแบนเนอร์ประกาศด้านบนแอป
                <small>แสดงแถบแจ้งข่าวสารเหนือเนื้อหาทุกหน้าในแอปใช้งานจริง</small>
              </span>
              <input
                className="switch"
                type="checkbox"
                checked={cur.announcement.enabled}
                onChange={(e) => patchAnn({ enabled: e.target.checked })}
              />
            </label>

            <div className="field">
              <label>ข้อความประกาศ</label>
              <input
                maxLength={300}
                placeholder="เช่น กรุณาบันทึกใบตรวจสภาพรถก่อนออกวิ่งทุกเช้า"
                value={cur.announcement.text}
                onChange={(e) => patchAnn({ text: e.target.value })}
              />
            </div>

            <div className="fp-grid-3">
              <div className="field">
                <label>ระดับความสำคัญ</label>
                <SearchSelect
                  aria-label="ระดับความสำคัญประกาศ"
                  value={cur.announcement.tone}
                  onChange={(e) => patchAnn({ tone: e.target.value as AnnouncementSettings["tone"] })}
                >
                  <option value="info">ข่าวสารทั่วไป (Info)</option>
                  <option value="success">แจ้งผลสำเร็จ (Success)</option>
                  <option value="warning">แจ้งเตือน (Warning)</option>
                  <option value="danger">ประกาศด่วน (Urgent)</option>
                </SearchSelect>
              </div>
              <div className="field">
                <label>วันเริ่มแสดง (ไม่บังคับ)</label>
                <input
                  type="date"
                  value={cur.announcement.start_at}
                  onChange={(e) => patchAnn({ start_at: e.target.value })}
                />
              </div>
              <div className="field">
                <label>วันสิ้นสุด (ไม่บังคับ)</label>
                <input
                  type="date"
                  value={cur.announcement.end_at}
                  onChange={(e) => patchAnn({ end_at: e.target.value })}
                />
              </div>
            </div>

            <label className="toggle-setting">
              <span>
                อนุญาตให้ผู้ใช้กดปิดแถบประกาศชั่วคราวได้
                <small>หากปิดไว้ แถบประกาศจะแสดงค้างตลอดช่วงเวลาที่กำหนด</small>
              </span>
              <input
                className="switch"
                type="checkbox"
                checked={cur.announcement.dismissible}
                onChange={(e) => patchAnn({ dismissible: e.target.checked })}
              />
            </label>

            {cur.announcement.text.trim() && (
              <div className={`runtime-announcement tone-${cur.announcement.tone}`} style={{ borderRadius: 8 }}>
                <span>{cur.announcement.text}</span>
              </div>
            )}
          </div>
        )}

        {tab === "empty" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 18 }}>
            <div className="fp-grid-2">
              <div className="field">
                <label>ข้อความหัวข้อเมื่อไม่มีข้อมูล</label>
                <input
                  maxLength={100}
                  placeholder="เช่น ยังไม่มีรายการในขณะนี้"
                  value={cur.empty_state.empty_title}
                  onChange={(e) => patchEmpty({ empty_title: e.target.value })}
                />
              </div>
              <div className="field">
                <label>คำอธิบายเพิ่มเติมเมื่อไม่มีข้อมูล</label>
                <input
                  maxLength={200}
                  placeholder="เช่น กดปุ่ม + มุมขวาล่างเพื่อเพิ่มรายการใหม่"
                  value={cur.empty_state.empty_subtitle}
                  onChange={(e) => patchEmpty({ empty_subtitle: e.target.value })}
                />
              </div>
            </div>

            <div className="field">
              <label>รูปแบบหน้าจอกำลังโหลด (Loading Style)</label>
              <SearchSelect
                aria-label="รูปแบบหน้าจอกำลังโหลด"
                value={cur.empty_state.loading_variant}
                onChange={(e) => patchEmpty({ loading_variant: e.target.value as EmptyAndLoadingSettings["loading_variant"] })}
              >
                <option value="default">มาตรฐาน (Spinner / ข้อความตามค่าด้านบน)</option>
                <option value="skeleton">Skeleton Shimmer (โครงร่างกำลังโหลด)</option>
                <option value="top_bar">Top Progress Bar (แถบเส้นโหลดเรียบหรู)</option>
                <option value="brand">Brand Splash (โลโก้แอปพร้อมข้อความ)</option>
              </SearchSelect>
            </div>

            <div className="field">
              <label>ไอคอนหน้าไม่มีข้อมูล</label>
              <IconPicker
                value={cur.empty_state.empty_icon}
                automatic="table"
                disabled={busy}
                onChange={(icon) => patchEmpty({ empty_icon: icon || "table" })}
              />
            </div>
          </div>
        )}
      </fieldset>
    </section>
  );
}
