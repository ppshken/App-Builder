"use client";
import { useEffect, useRef, useState } from "react";
import {
  formatRelativeThaiTime,
  type InAppNotification,
} from "@/lib/in-app-notifications-types";
import type { AppView } from "@/lib/views";
import Icon from "./Icon";

type Props = {
  application: string;
  notificationsView?: AppView;
  onClose: () => void;
  onUnreadChange: (unreadCount: number) => void;
  onOpenRecord: (table: string, rowId: number) => void;
  onOpenView: (viewName: string) => void;
};

export default function NotificationBellPanel({
  application,
  notificationsView,
  onClose,
  onUnreadChange,
  onOpenRecord,
  onOpenView,
}: Props) {
  const [items, setItems] = useState<InAppNotification[]>([]);
  const [unread, setUnread] = useState(0);
  const [filter, setFilter] = useState<"all" | "unread">("all");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dragY, setDragY] = useState(0);
  const startY = useRef<number | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams({ limit: "40" });
      if (application && application !== "default") qs.set("app", application);
      const r = await fetch(`/api/notifications?${qs.toString()}`, {
        headers: { "x-nocode-app": application, "x-nocode-route-app": application },
        cache: "no-store",
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || "โหลดการแจ้งเตือนไม่สำเร็จ");
      setItems(Array.isArray(j.notifications) ? j.notifications : []);
      const u = Number(j.unread_count || 0);
      setUnread(u);
      onUnreadChange(u);
    } catch (e) {
      setError(e instanceof Error ? e.message : "โหลดการแจ้งเตือนไม่สำเร็จ");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
  }, [application]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const onClickOutside = (e: MouseEvent) => {
      if (panelRef.current && !panelRef.current.contains(e.target as Node)) {
        if ((e.target as HTMLElement)?.closest(".header-bell-button")) return;
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClickOutside);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClickOutside);
    };
  }, [onClose]);

  async function markRead(item: InAppNotification) {
    if (!item.is_read) {
      setItems((prev) => prev.map((x) => (x.id === item.id ? { ...x, is_read: true } : x)));
      const nextUnread = Math.max(0, unread - 1);
      setUnread(nextUnread);
      onUnreadChange(nextUnread);
      fetch("/api/notifications", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-nocode-app": application,
          "x-nocode-route-app": application,
        },
        body: JSON.stringify({ action: "read", id: item.id }),
      }).catch(() => {});
    }
    if (item.table_name && item.row_id) {
      onClose();
      onOpenRecord(item.table_name, item.row_id);
    } else if (item.view_name) {
      onClose();
      onOpenView(item.view_name);
    }
  }

  async function markAllRead() {
    if (busy || unread === 0) return;
    setBusy(true);
    try {
      const r = await fetch("/api/notifications", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "x-nocode-app": application,
          "x-nocode-route-app": application,
        },
        body: JSON.stringify({ action: "read_all" }),
      });
      if (r.ok) {
        setItems((prev) => prev.map((x) => ({ ...x, is_read: true })));
        setUnread(0);
        onUnreadChange(0);
      }
    } finally {
      setBusy(false);
    }
  }

  const visible = filter === "unread" ? items.filter((i) => !i.is_read) : items;

  const onSheetTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    startY.current = e.touches[0].clientY;
  };
  const onSheetTouchMove = (e: React.TouchEvent) => {
    if (startY.current === null) return;
    setDragY(Math.max(0, e.touches[0].clientY - startY.current));
  };
  const onSheetTouchEnd = () => {
    if (startY.current === null) return;
    startY.current = null;
    if (dragY > 75) {
      setDragY(0);
      onClose();
    } else {
      setDragY(0);
    }
  };

  return (
    <>
      <div className="notif-mobile-backdrop" onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        className="notif-dropdown mobile-bottom-sheet"
        style={dragY > 0 ? { transform: `translateY(${dragY}px)`, transition: "none" } : undefined}
        role="dialog"
        aria-label="ศูนย์การแจ้งเตือน"
      >
        <div
          className="sheet-drag-handle"
          onTouchStart={onSheetTouchStart}
          onTouchMove={onSheetTouchMove}
          onTouchEnd={onSheetTouchEnd}
          onTouchCancel={onSheetTouchEnd}
          aria-hidden="true"
        >
          <span />
        </div>
        <header
          className="notif-dropdown-head"
          onTouchStart={onSheetTouchStart}
          onTouchMove={onSheetTouchMove}
          onTouchEnd={onSheetTouchEnd}
          onTouchCancel={onSheetTouchEnd}
        >
        <div className="notif-dropdown-title">
          <strong>การแจ้งเตือน</strong>
          {unread > 0 && <span className="badge notif-unread-pill">{unread} ใหม่</span>}
        </div>
        <div className="notif-dropdown-actions">
          <button
            type="button"
            className="notif-text-btn"
            disabled={busy || unread === 0}
            onClick={markAllRead}
          >
            อ่านทั้งหมดแล้ว
          </button>
          <button type="button" className="icon-button" aria-label="ปิดการแจ้งเตือน" onClick={onClose}>
            <Icon name="close" width="16" height="16" />
          </button>
        </div>
      </header>

      <div className="notif-filter-bar" role="tablist" aria-label="กรองการแจ้งเตือน">
        <button
          type="button"
          role="tab"
          aria-selected={filter === "all"}
          onClick={() => setFilter("all")}
        >
          ทั้งหมด ({items.length})
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={filter === "unread"}
          onClick={() => setFilter("unread")}
        >
          ยังไม่อ่าน ({unread})
        </button>
      </div>

      <div className="notif-list">
        {loading ? (
          <div className="notif-empty">กำลังโหลดการแจ้งเตือน…</div>
        ) : error ? (
          <div className="notif-empty">{error}</div>
        ) : visible.length === 0 ? (
          <div className="notif-empty">
            {filter === "unread" ? "ไม่มีการแจ้งเตือนที่ยังไม่อ่าน" : "ยังไม่มีการแจ้งเตือนในขณะนี้"}
          </div>
        ) : (
          visible.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`notif-item ${item.is_read ? "is-read" : "is-unread"}`}
              onClick={() => markRead(item)}
            >
              <span className="notif-dot" aria-hidden="true" />
              <div className="notif-item-body">
                <div className="notif-item-top">
                  <strong className="notif-item-title">{item.title}</strong>
                  <small className="notif-item-time">{formatRelativeThaiTime(item.created_at)}</small>
                </div>
                {item.body && <p className="notif-item-text">{item.body}</p>}
                {(item.row_id || item.view_name) && (
                  <span className="notif-item-link">เปิดดูรายละเอียด ↗</span>
                )}
              </div>
            </button>
          ))
        )}
      </div>

      {notificationsView && (
        <footer className="notif-dropdown-foot">
          <button
            type="button"
            className="notif-text-btn"
            onClick={() => {
              onClose();
              onOpenView(notificationsView.name);
            }}
          >
            เปิดหน้า “{notificationsView.label}” →
          </button>
        </footer>
      )}
      </div>
    </>
  );
}
