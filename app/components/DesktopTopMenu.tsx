"use client";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { menuViewGroups, viewIcon, type AppView } from "@/lib/views";
import type { IconName } from "@/lib/icons";
import Icon from "./Icon";

type TopMenuProps = {
  views: AppView[];
  activeName: string;
  badgeCount: (v: AppView) => number | null;
  groupIcons?: Record<string, string>;
  onSelect: (v: AppView) => void;
};

type TopEntry =
  | { kind: "view"; key: string; view: AppView }
  | { kind: "group"; key: string; name: string; views: AppView[] };

export default function DesktopTopMenu({ views, activeName, badgeCount, groupIcons, onSelect }: TopMenuProps) {
  const [openKey, setOpenKey] = useState<string>("");
  const [visibleCount, setVisibleCount] = useState<number>(999);
  const navRef = useRef<HTMLElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);

  const entries = useMemo<TopEntry[]>(() => {
    const out: TopEntry[] = [];
    for (const g of menuViewGroups(views)) {
      if (!g.name) {
        for (const v of g.views) out.push({ kind: "view", key: "v:" + v.name, view: v });
      } else {
        out.push({ kind: "group", key: "g:" + g.name, name: g.name, views: g.views });
      }
    }
    return out;
  }, [views]);

  useLayoutEffect(() => {
    const nav = navRef.current;
    const measure = measureRef.current;
    if (!nav || !measure) return;

    const recalc = () => {
      const avail = nav.clientWidth;
      if (avail <= 0) return;
      const children = Array.from(measure.children) as HTMLElement[];
      const widths = children.map((el) => Math.ceil(el.getBoundingClientRect().width) + 4);
      const total = widths.reduce((a, b) => a + b, 0);
      if (total <= avail) {
        setVisibleCount(entries.length);
        return;
      }
      const moreBtnReserve = 96;
      let used = 0;
      let fit = 0;
      for (const w of widths) {
        if (used + w + moreBtnReserve <= avail) {
          used += w;
          fit++;
        } else {
          break;
        }
      }
      setVisibleCount(Math.max(1, fit));
    };

    recalc();
    const obs = new ResizeObserver(recalc);
    obs.observe(nav);
    return () => obs.disconnect();
  }, [entries]);

  useEffect(() => {
    if (!openKey) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpenKey("");
    };
    const onClick = (e: MouseEvent) => {
      if (navRef.current && !navRef.current.contains(e.target as Node)) setOpenKey("");
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [openKey]);

  const shown = entries.slice(0, visibleCount);
  const overflow = entries.slice(visibleCount);
  const overflowHasActive = overflow.some((e) =>
    e.kind === "view" ? e.view.name === activeName : e.views.some((x) => x.name === activeName)
  );

  const renderEntry = (entry: TopEntry, forMeasure = false) => {
    if (entry.kind === "view") {
      const x = entry.view;
      const cnt = badgeCount(x);
      return (
        <button
          key={entry.key}
          type="button"
          className="desktop-top-nav-item"
          aria-current={!forMeasure && activeName === x.name ? "page" : undefined}
          title={x.label}
          tabIndex={forMeasure ? -1 : undefined}
          onClick={
            forMeasure
              ? undefined
              : () => {
                  setOpenKey("");
                  onSelect(x);
                }
          }
        >
          <Icon name={viewIcon(x)} width="15" height="15" />
          <span>{x.label}</span>
          {cnt !== null && (
            <span className={`desktop-top-badge badge-tone-${x.display?.badge_color || "neutral"}`}>
              {cnt > 99 ? "99+" : cnt}
            </span>
          )}
        </button>
      );
    }

    const isOpen = !forMeasure && openKey === entry.key;
    const hasActive = !forMeasure && entry.views.some((x) => x.name === activeName);
    const groupBadgeSum = entry.views.reduce((sum, x) => sum + (badgeCount(x) || 0), 0);
    const groupIcon = groupIcons?.[entry.name] as IconName | undefined;

    return (
      <div key={entry.key} className={`desktop-top-group ${isOpen ? "is-open" : ""}`}>
        <button
          type="button"
          className="desktop-top-nav-item desktop-top-group-btn"
          aria-expanded={forMeasure ? undefined : isOpen}
          aria-haspopup={forMeasure ? undefined : "menu"}
          data-active={hasActive ? "true" : undefined}
          tabIndex={forMeasure ? -1 : undefined}
          onClick={forMeasure ? undefined : () => setOpenKey((prev) => (prev === entry.key ? "" : entry.key))}
        >
          {groupIcon && <Icon name={groupIcon} width="15" height="15" />}
          <span>{entry.name}</span>
          {groupBadgeSum > 0 && (
            <span className="desktop-top-badge badge-tone-neutral">
              {groupBadgeSum > 99 ? "99+" : groupBadgeSum}
            </span>
          )}
          <Icon
            name="chevron"
            width="12"
            height="12"
            style={{ transform: isOpen ? "rotate(-90deg)" : "rotate(90deg)", transition: "transform 0.15s ease" }}
          />
        </button>

        {isOpen && (
          <div className="desktop-top-dropdown" role="menu" aria-label={entry.name}>
            {entry.views.map((x) => {
              const cnt = badgeCount(x);
              return (
                <button
                  key={x.name}
                  type="button"
                  role="menuitem"
                  className="desktop-top-dropdown-item"
                  aria-current={activeName === x.name ? "page" : undefined}
                  onClick={() => {
                    setOpenKey("");
                    onSelect(x);
                  }}
                >
                  <Icon name={viewIcon(x)} width="15" height="15" />
                  <span className="desktop-top-dropdown-label">{x.label}</span>
                  {cnt !== null && (
                    <span className={`runtime-menu-badge badge-tone-${x.display?.badge_color || "neutral"}`}>
                      {cnt > 99 ? "99+" : cnt}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  };

  return (
    <nav ref={navRef} className="desktop-top-nav" aria-label="เมนูหลักด้านบน">
      {/* Hidden offscreen measurer for exact single-row fit */}
      <div ref={measureRef} className="desktop-top-measure" aria-hidden="true">
        {entries.map((e) => renderEntry(e, true))}
      </div>

      {shown.map((e) => renderEntry(e, false))}

      {overflow.length > 0 && (
        <div className={`desktop-top-group ${openKey === "__more__" ? "is-open" : ""}`}>
          <button
            type="button"
            className="desktop-top-nav-item desktop-top-group-btn"
            aria-expanded={openKey === "__more__"}
            aria-haspopup="menu"
            data-active={overflowHasActive ? "true" : undefined}
            onClick={() => setOpenKey((prev) => (prev === "__more__" ? "" : "__more__"))}
          >
            <span>เพิ่มเติม</span>
            <Icon
              name="chevron"
              width="12"
              height="12"
              style={{ transform: openKey === "__more__" ? "rotate(-90deg)" : "rotate(90deg)", transition: "transform 0.15s ease" }}
            />
          </button>

          {openKey === "__more__" && (
            <div className="desktop-top-dropdown align-right" role="menu" aria-label="เมนูเพิ่มเติม">
              {overflow.map((entry) =>
                entry.kind === "view" ? (
                  <button
                    key={entry.key}
                    type="button"
                    role="menuitem"
                    className="desktop-top-dropdown-item"
                    aria-current={activeName === entry.view.name ? "page" : undefined}
                    onClick={() => {
                      setOpenKey("");
                      onSelect(entry.view);
                    }}
                  >
                    <Icon name={viewIcon(entry.view)} width="15" height="15" />
                    <span className="desktop-top-dropdown-label">{entry.view.label}</span>
                    {badgeCount(entry.view) !== null && (
                      <span className={`runtime-menu-badge badge-tone-${entry.view.display?.badge_color || "neutral"}`}>
                        {badgeCount(entry.view)! > 99 ? "99+" : badgeCount(entry.view)}
                      </span>
                    )}
                  </button>
                ) : (
                  <div key={entry.key} className="desktop-top-dropdown-section">
                    <div className="desktop-top-dropdown-heading">{entry.name}</div>
                    {entry.views.map((x) => {
                      const cnt = badgeCount(x);
                      return (
                        <button
                          key={x.name}
                          type="button"
                          role="menuitem"
                          className="desktop-top-dropdown-item"
                          aria-current={activeName === x.name ? "page" : undefined}
                          onClick={() => {
                            setOpenKey("");
                            onSelect(x);
                          }}
                        >
                          <Icon name={viewIcon(x)} width="15" height="15" />
                          <span className="desktop-top-dropdown-label">{x.label}</span>
                          {cnt !== null && (
                            <span className={`runtime-menu-badge badge-tone-${x.display?.badge_color || "neutral"}`}>
                              {cnt > 99 ? "99+" : cnt}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )
              )}
            </div>
          )}
        </div>
      )}
    </nav>
  );
}

export function DesktopSystemMenu({
  userName,
  email,
  onInstall,
  onMyApps,
  onProfile,
  onUserSettings,
  onLogout,
  onLogoutAll,
}: {
  userName?: string;
  email?: string;
  onInstall: () => void;
  onMyApps: () => void;
  onProfile: () => void;
  onUserSettings: () => void;
  onLogout: () => void;
  onLogoutAll: () => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className="desktop-top-group">
      <button
        type="button"
        className="icon-button"
        aria-label="เมนูของระบบ"
        title="เมนูของระบบ"
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => setOpen((v) => !v)}
      >
        <Icon name="settings" />
      </button>

      {open && (
        <div className="desktop-top-dropdown align-right" role="menu" aria-label="เมนูของระบบ">
          {(userName || email) && (
            <div className="desktop-system-user">
              <strong>{userName || "ผู้ใช้งาน"}</strong>
              {email && <small>{email}</small>}
            </div>
          )}
          <button type="button" role="menuitem" className="desktop-top-dropdown-item" onClick={() => { setOpen(false); onMyApps(); }}>
            <Icon name="grid" width="15" height="15" />
            <span className="desktop-top-dropdown-label">แอปของฉัน</span>
          </button>
          <button type="button" role="menuitem" className="desktop-top-dropdown-item" onClick={() => { setOpen(false); onProfile(); }}>
            <Icon name="users" width="15" height="15" />
            <span className="desktop-top-dropdown-label">โปรไฟล์ของฉัน</span>
          </button>
          <button type="button" role="menuitem" className="desktop-top-dropdown-item" onClick={() => { setOpen(false); onUserSettings(); }}>
            <Icon name="settings" width="15" height="15" />
            <span className="desktop-top-dropdown-label">ค่าตั้งค่าของฉัน</span>
          </button>
          <button type="button" role="menuitem" className="desktop-top-dropdown-item" onClick={() => { setOpen(false); onInstall(); }}>
            <Icon name="phone" width="15" height="15" />
            <span className="desktop-top-dropdown-label">ติดตั้งแอพ</span>
          </button>
          <div className="desktop-top-dropdown-divider" />
          <button type="button" role="menuitem" className="desktop-top-dropdown-item" onClick={() => { setOpen(false); onLogout(); }}>
            <Icon name="external" width="15" height="15" />
            <span className="desktop-top-dropdown-label">ออกจากระบบ</span>
          </button>
          <button type="button" role="menuitem" className="desktop-top-dropdown-item" onClick={() => { setOpen(false); onLogoutAll(); }}>
            <Icon name="users" width="15" height="15" />
            <span className="desktop-top-dropdown-label">ออกจากระบบทุกอุปกรณ์</span>
          </button>
        </div>
      )}
    </div>
  );
}
