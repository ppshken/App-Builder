"use client";
import { useRef, useState, type CSSProperties, type ReactNode } from "react";
import Icon from "./Icon";

type Props = {
  className?: string;
  style?: CSSProperties;
  enabled?: boolean;
  canEdit?: boolean;
  canDelete?: boolean;
  busy?: boolean;
  onEdit?: () => void;
  onDelete?: () => void;
  children: ReactNode;
};

export default function SwipeableRecordCard({
  className = "",
  style,
  enabled = true,
  canEdit = false,
  canDelete = false,
  busy = false,
  onEdit,
  onDelete,
  children,
}: Props) {
  const actionsCount = enabled ? (canEdit ? 1 : 0) + (canDelete ? 1 : 0) : 0;
  const maxReveal = actionsCount * 72;
  const [offset, setOffset] = useState(0);
  const [swiping, setSwiping] = useState(false);

  const startX = useRef<number | null>(null);
  const startY = useRef<number | null>(null);
  const baseOffset = useRef(0);
  const locked = useRef<"none" | "h" | "v">("none");

  if (actionsCount === 0) {
    return (
      <article className={className} style={style}>
        {children}
      </article>
    );
  }

  function onTouchStart(e: React.TouchEvent<HTMLElement>) {
    if (busy || e.touches.length !== 1) return;
    startX.current = e.touches[0].clientX;
    startY.current = e.touches[0].clientY;
    baseOffset.current = offset;
    locked.current = "none";
  }

  function onTouchMove(e: React.TouchEvent<HTMLElement>) {
    if (startX.current === null || startY.current === null) return;
    const dx = e.touches[0].clientX - startX.current;
    const dy = e.touches[0].clientY - startY.current;

    if (locked.current === "none") {
      if (Math.abs(dx) < 8 && Math.abs(dy) < 8) return;
      locked.current = Math.abs(dx) > Math.abs(dy) * 1.2 ? "h" : "v";
      if (locked.current === "h") setSwiping(true);
    }
    if (locked.current !== "h") return;

    const next = Math.max(-maxReveal, Math.min(0, baseOffset.current + dx));
    setOffset(next);
  }

  function onTouchEnd() {
    if (startX.current === null) return;
    startX.current = null;
    startY.current = null;
    const wasH = locked.current === "h";
    locked.current = "none";
    setSwiping(false);

    if (!wasH) return;
    if (offset < -maxReveal * 0.42) {
      setOffset(-maxReveal);
      try {
        navigator.vibrate?.(8);
      } catch {}
    } else {
      setOffset(0);
    }
  }

  return (
    <div className={`swipe-card-shell ${offset < 0 ? "is-open" : ""}`}>
      {offset < 0 && <div className="swipe-card-actions" aria-hidden={offset === 0}>
        {canEdit && (
          <button
            type="button"
            className="swipe-action-btn swipe-edit"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              setOffset(0);
              onEdit?.();
            }}
          >
            <Icon name="edit" width="16" height="16" />
            <span>แก้ไข</span>
          </button>
        )}
        {canDelete && (
          <button
            type="button"
            className="swipe-action-btn swipe-delete"
            disabled={busy}
            onClick={(e) => {
              e.stopPropagation();
              setOffset(0);
              onDelete?.();
            }}
          >
            <Icon name="trash" width="16" height="16" />
            <span>ลบ</span>
          </button>
        )}
      </div>}

      <article
        className={`${className} swipe-card-surface ${swiping ? "is-swiping" : ""}`}
        style={{
          ...style,
          transform: offset !== 0 ? `translateX(${offset}px)` : undefined,
        }}
        onTouchStart={onTouchStart}
        onTouchMove={onTouchMove}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
        onClickCapture={(e) => {
          if (offset < 0) {
            e.preventDefault();
            e.stopPropagation();
            setOffset(0);
          }
        }}
      >
        {children}
      </article>
    </div>
  );
}
