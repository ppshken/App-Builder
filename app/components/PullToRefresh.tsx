"use client";
import { useRef, useState, type ReactNode } from "react";
import Icon from "./Icon";

const THRESHOLD = 58;
const MAX_PULL = 86;

type Props = {
  disabled?: boolean;
  onRefresh: () => void;
  children: ReactNode;
};

export default function PullToRefresh({ disabled = false, onRefresh, children }: Props) {
  const [pull, setPull] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const startY = useRef<number | null>(null);
  const startX = useRef<number | null>(null);
  const crossed = useRef(false);
  const pulling = useRef(false);

  function isAtTop(target: EventTarget | null): boolean {
    if (window.scrollY > 2) return false;
    let el = target instanceof HTMLElement ? target : null;
    while (el) {
      if (el.scrollTop > 2) return false;
      el = el.parentElement;
    }
    return true;
  }

  function handleTouchStart(e: React.TouchEvent<HTMLDivElement>) {
    if (disabled || refreshing || e.touches.length !== 1) return;
    if (!isAtTop(e.target)) return;
    startY.current = e.touches[0].clientY;
    startX.current = e.touches[0].clientX;
    crossed.current = false;
    pulling.current = false;
  }

  function handleTouchMove(e: React.TouchEvent<HTMLDivElement>) {
    if (startY.current === null || startX.current === null || disabled || refreshing) return;
    const dy = e.touches[0].clientY - startY.current;
    const dx = Math.abs(e.touches[0].clientX - startX.current);

    if (!pulling.current) {
      if (dy <= 6 || dx > dy) {
        if (dy < -4 || dx > 12) startY.current = null;
        return;
      }
      pulling.current = true;
    }

    if (dy <= 0) {
      setPull(0);
      return;
    }
    const damped = Math.min(MAX_PULL, Math.round(dy * 0.48));
    if (damped >= THRESHOLD && !crossed.current) {
      crossed.current = true;
      try {
        navigator.vibrate?.(10);
      } catch {}
    } else if (damped < THRESHOLD) {
      crossed.current = false;
    }
    setPull(damped);
  }

  function handleTouchEnd() {
    if (startY.current === null) return;
    startY.current = null;
    startX.current = null;
    pulling.current = false;

    if (pull >= THRESHOLD && !refreshing) {
      setRefreshing(true);
      setPull(52);
      try {
        onRefresh();
      } finally {
        window.setTimeout(() => {
          setRefreshing(false);
          setPull(0);
        }, 650);
      }
    } else {
      setPull(0);
    }
  }

  const ready = pull >= THRESHOLD;
  const visible = pull > 4 || refreshing;

  return (
    <div
      className="ptr-container"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
      onTouchCancel={handleTouchEnd}
    >
      <div
        className={`ptr-indicator ${visible ? "is-visible" : ""} ${ready ? "is-ready" : ""} ${refreshing ? "is-refreshing" : ""}`}
        style={{ height: visible ? pull : 0 }}
        aria-hidden={!visible}
      >
        <div className="ptr-pill">
          {refreshing ? (
            <>
              <span className="app-loading-spinner ptr-spinner" />
              <span>กำลังอัปเดต…</span>
            </>
          ) : (
            <>
              <span className="ptr-arrow" style={{ transform: ready ? "rotate(180deg)" : "rotate(0deg)" }}>
                <Icon name="refresh" width="15" height="15" />
              </span>
              <span>{ready ? "ปล่อยเพื่ออัปเดต" : "ดึงลงเพื่อรีเฟรช"}</span>
            </>
          )}
        </div>
      </div>
      {children}
    </div>
  );
}
