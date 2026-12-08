"use client";
import { pwaApplication, runtimePath } from "@/lib/pwa";
import { useEffect, useState } from "react";
import { useAuth } from "@/app/components/AuthProvider";
import { useAppSettings } from "@/app/components/AppSettingsProvider";
import AppIcon from "@/app/components/AppIcon";
import { clearRuntimeCache } from "@/lib/runtime-cache";

export default function LoginPage() {
  const { needsSetup } = useAuth();
  const { settings } = useAppSettings();
  const [account, setAccount] = useState("");
  const [nickname, setNickname] = useState("");
  const [department, setDepartment] = useState("");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [restored, setRestored] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setReady(true);
    const next = new URLSearchParams(location.search).get("next") || "";
    setRestored(new URL(next, location.origin).searchParams.get("restored") === "1");
  }, []);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError("");
    if (needsSetup && password !== confirmation) {
      setError("รหัสผ่านทั้งสองช่องไม่ตรงกัน กรุณากรอกใหม่");
      return;
    }
    setBusy(true);
    try {
      const response = await fetch("/api/auth/" + (needsSetup ? "setup" : "login"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name,
          email,
          password,
          username: needsSetup ? account : email,
          nickname,
          department,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw Error(data.error);
      clearRuntimeCache();
      try {
        localStorage.setItem("nocode:auth", String(Date.now()));
      } catch {}
      const requested =
        new URLSearchParams(location.search).get("next") ||
        (pwaApplication(location.pathname) ? runtimePath() : null);
      const next =
        !requested || requested === "/" || requested === "/run"
          ? data.redirectTo?.startsWith("/run?view=")
            ? data.redirectTo
            : requested || data.redirectTo || "/"
          : requested;
      const target = (() => {
        try {
          return new URL(next, location.origin);
        } catch {
          return new URL("/", location.origin);
        }
      })();
      location.assign(
        next.startsWith("/") &&
          !next.startsWith("//") &&
          target.origin === location.origin &&
          target.pathname !== "/login"
          ? target.pathname + target.search
          : "/"
      );
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  const loginCfg = settings.header?.appearance?.login;
  const isSplit = !needsSetup && loginCfg?.layout === "split";
  const heading = needsSetup ? "สร้างบัญชีเจ้าของแอป" : loginCfg?.title || "เข้าสู่ระบบ";
  const sub = needsSetup
    ? "ตั้งบัญชีครั้งแรกเพื่อจัดการแอปและข้อมูลของคุณ"
    : loginCfg?.subtitle || "ใช้อีเมลและรหัสผ่านของบัญชีคุณ";
  const showBrand =
    !needsSetup &&
    loginCfg?.show_app_icon !== false &&
    (!!loginCfg?.logo_url || !!settings.icon_image || !!settings.name);

  const formCard = (
    <section className="auth-card" aria-labelledby="auth-title">
      {showBrand && (
        <div className="auth-brand">
          {loginCfg?.logo_url ? (
            <img className="auth-brand-logo" src={loginCfg.logo_url} alt={settings.name} />
          ) : (
            <span className="auth-brand-icon">
              <AppIcon settings={settings} />
            </span>
          )}
        </div>
      )}
      <h1 id="auth-title">{heading}</h1>
      <p className="hint">{sub}</p>
      {restored && (
        <div className="success-banner" role="status">
          กู้คืนข้อมูลเรียบร้อยแล้ว กรุณาเข้าสู่ระบบใหม่ด้วยบัญชีเดิม
        </div>
      )}
      <form onSubmit={submit}>
        {needsSetup && (
          <label htmlFor="auth-name">
            ชื่อ
            <input
              id="auth-name"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              required
              maxLength={100}
              disabled={busy || !ready}
            />
          </label>
        )}
        {needsSetup && (
          <>
            <label>
              บัญชีผู้ใช้
              <input
                required
                maxLength={100}
                value={account}
                onChange={(e) => setAccount(e.target.value)}
                disabled={busy || !ready}
              />
            </label>
            <label>
              ชื่อเล่น
              <input
                required
                maxLength={100}
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                disabled={busy || !ready}
              />
            </label>
            <label>
              แผนก
              <input
                required
                maxLength={100}
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                disabled={busy || !ready}
              />
            </label>
          </>
        )}
        <label htmlFor="auth-email">
          {needsSetup ? "อีเมล (ไม่บังคับ)" : "บัญชีผู้ใช้หรืออีเมล"}
          <input
            id="auth-email"
            type={needsSetup ? "email" : "text"}
            autoComplete="username"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required={!needsSetup}
            maxLength={254}
            disabled={busy || !ready}
          />
        </label>
        <label htmlFor="auth-password">
          รหัสผ่าน
          <input
            id="auth-password"
            type="password"
            autoComplete={needsSetup ? "new-password" : "current-password"}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            minLength={needsSetup ? 4 : undefined}
            maxLength={128}
            disabled={busy || !ready}
          />
        </label>
        {needsSetup && (
          <>
            <small className="hint">ใช้รหัสผ่าน 4–128 ตัวอักษร</small>
            <label htmlFor="auth-confirm">
              ยืนยันรหัสผ่าน
              <input
                id="auth-confirm"
                type="password"
                autoComplete="new-password"
                value={confirmation}
                onChange={(e) => setConfirmation(e.target.value)}
                required
                maxLength={128}
                disabled={busy || !ready}
              />
            </label>
          </>
        )}
        {error && (
          <div className="error-banner" role="alert">
            {error}
          </div>
        )}
        <button className="primary" disabled={busy || !ready} type="submit">
          {busy ? "กำลังตรวจสอบ…" : needsSetup ? "สร้างบัญชีเจ้าของแอป" : "เข้าสู่ระบบ"}
        </button>
      </form>
      <p className="auth-note">
        {loginCfg?.footer ||
          "เข้าสู่ระบบต่อเนื่องได้ โดยต่ออายุอัตโนมัติขณะใช้งาน · หากไม่เปิดใช้งาน 30 วัน กรุณาเข้าสู่ระบบใหม่"}
      </p>
    </section>
  );

  if (isSplit) {
    return (
      <main className="auth-page auth-page-split">
        <aside
          className="auth-split-cover"
          style={loginCfg?.cover_url ? { backgroundImage: `url(${loginCfg.cover_url})` } : undefined}
        >
          <div className="auth-split-overlay">
            <strong>{settings.name}</strong>
            {loginCfg?.subtitle && <p>{loginCfg.subtitle}</p>}
          </div>
        </aside>
        <div className="auth-split-form">{formCard}</div>
      </main>
    );
  }

  return (
    <main
      className="auth-page"
      style={
        !needsSetup && loginCfg?.cover_url
          ? {
              backgroundImage: `linear-gradient(rgba(15,23,42,0.45),rgba(15,23,42,0.45)),url(${loginCfg.cover_url})`,
              backgroundSize: "cover",
              backgroundPosition: "center",
            }
          : undefined
      }
    >
      {formCard}
    </main>
  );
}
