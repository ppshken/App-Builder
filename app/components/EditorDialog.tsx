"use client";
import { useEffect, useRef, useState } from "react";
import Icon from "./Icon";

export default function EditorDialog({
  title,
  subtitle,
  busy = false,
  onClose,
  children,
  footer,
  wide = false,
  columnDialog = false,
  actions,
  className = "",
  stopCancelPropagation = false,
}: {
  title: string;
  subtitle?: React.ReactNode;
  busy?: boolean;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  wide?: boolean;
  columnDialog?: boolean;
  actions?: React.ReactNode;
  className?: string;
  stopCancelPropagation?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [dragY, setDragY] = useState(0);
  const startY = useRef<number | null>(null);

  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);

  function onHandleTouchStart(e: React.TouchEvent) {
    if (busy || e.touches.length !== 1) return;
    startY.current = e.touches[0].clientY;
  }
  function onHandleTouchMove(e: React.TouchEvent) {
    if (startY.current === null) return;
    const dy = e.touches[0].clientY - startY.current;
    setDragY(Math.max(0, dy));
  }
  function onHandleTouchEnd() {
    if (startY.current === null) return;
    startY.current = null;
    if (dragY > 75 && !busy) {
      setDragY(0);
      onClose();
    } else {
      setDragY(0);
    }
  }

  return (
    <dialog
      ref={ref}
      className={`editor-dialog mobile-bottom-sheet ${wide ? "wide-dialog" : ""} ${columnDialog ? "column-dialog" : ""} ${className}`}
      style={dragY > 0 ? { transform: `translateY(${dragY}px)`, transition: "none" } : undefined}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        if (stopCancelPropagation) e.stopPropagation();
        if (!busy) onClose();
      }}
    >
      <div
        className="sheet-drag-handle"
        onTouchStart={onHandleTouchStart}
        onTouchMove={onHandleTouchMove}
        onTouchEnd={onHandleTouchEnd}
        onTouchCancel={onHandleTouchEnd}
        aria-hidden="true"
      >
        <span />
      </div>
      <header
        className="dialog-header"
        onTouchStart={onHandleTouchStart}
        onTouchMove={onHandleTouchMove}
        onTouchEnd={onHandleTouchEnd}
        onTouchCancel={onHandleTouchEnd}
      >
        <div>
          <h2>{title}</h2>
          {subtitle && <p>{subtitle}</p>}
        </div>
        {actions}
        <button className="icon-button" aria-label={`ปิด${title}`} disabled={busy} onClick={onClose}>
          <Icon name="close" />
        </button>
      </header>
      <div className="dialog-body">{children}</div>
      {footer && <footer className="dialog-footer">{footer}</footer>}
    </dialog>
  );
}
