import type { NotifyChannel } from "./workflow-config";

export type ReportFormat = "xlsx" | "csv" | "summary";
export type ScheduleKind = "daily" | "weekly" | "monthly" | "interval";
export type ReportDateRange = "all" | "today" | "yesterday" | "this_week" | "last_7_days" | "this_month" | "last_month";
export type LineCardStyle = "receipt" | "standard" | "text";

export type ScheduledReportRecord = {
  id: string;
  app_id: string;
  label: string;
  table_name: string;
  slice_name: string;
  columns: string[];
  date_column: string;
  date_range: ReportDateRange;
  group_column: string;
  custom_template: string;
  skip_if_empty: boolean;
  line_card_style: LineCardStyle;
  line_card_badge: string;
  line_card_color: string;
  format: ReportFormat;
  channel: NotifyChannel;
  secret_key: string;
  targets: string;
  subject: string;
  schedule_kind: ScheduleKind;
  schedule_time: string;
  schedule_day: number;
  enabled: boolean;
  last_run_at: number | null;
  next_run_at: number;
  last_status: string;
  last_error: string;
  created_by: number;
  created_at: number;
};

export type ScheduledReportLog = {
  id: string;
  report_id: string;
  app_id: string;
  status: string;
  row_count: number;
  message: string;
  created_at: number;
};

export const REPORT_FORMATS: Record<ReportFormat, string> = {
  xlsx: "ไฟล์ Excel (.xlsx)",
  csv: "ไฟล์ CSV (.csv)",
  summary: "สรุปยอดข้อความ / การ์ด",
};

export const LINE_CARD_STYLES: Record<LineCardStyle, string> = {
  receipt: "การ์ดใบเสร็จ (Receipt · ซ้าย–ขวา)",
  standard: "การ์ดมาตรฐาน (หัวแถบสี)",
  text: "ข้อความธรรมดา (Text)",
};

export const REPORT_DATE_RANGES: Record<ReportDateRange, string> = {
  all: "ข้อมูลทั้งหมด (ไม่กรองวันที่)",
  today: "เฉพาะวันนี้",
  yesterday: "เฉพาะเมื่อวาน",
  this_week: "สัปดาห์นี้ (จันทร์–อาทิตย์)",
  last_7_days: "7 วันล่าสุด",
  this_month: "เดือนนี้",
  last_month: "เดือนที่แล้ว",
};

export const SCHEDULE_KINDS: Record<ScheduleKind, string> = {
  daily: "ทุกวัน",
  weekly: "ทุกสัปดาห์",
  monthly: "ทุกเดือน",
  interval: "ทุกๆ กี่นาที",
};

export const WEEKDAYS_TH = [
  [1, "วันจันทร์"],
  [2, "วันอังคาร"],
  [3, "วันพุธ"],
  [4, "วันพฤหัสบดี"],
  [5, "วันศุกร์"],
  [6, "วันเสาร์"],
  [7, "วันอาทิตย์"],
] as const;
