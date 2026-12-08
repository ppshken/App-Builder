export type InAppNotificationTone = "info" | "success" | "warning" | "danger";

export type InAppNotification = {
  id: string;
  app_id: string;
  user_id: number;
  title: string;
  body: string;
  tone: InAppNotificationTone;
  table_name: string;
  row_id: number | null;
  view_name: string;
  is_read: boolean;
  read_at: number | null;
  created_at: number;
};

export function formatRelativeThaiTime(ts: number, now = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((now - ts) / 1000));
  if (diffSec < 60) return "เมื่อสักครู่";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} นาทีที่แล้ว`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs} ชั่วโมงที่แล้ว`;
  const days = Math.floor(hrs / 24);
  if (days < 7) return `${days} วันที่แล้ว`;
  try {
    return new Date(ts).toLocaleDateString("th-TH", { day: "numeric", month: "short", year: "2-digit" });
  } catch {
    return "";
  }
}
