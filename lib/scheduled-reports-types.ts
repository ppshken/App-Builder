import type { NotifyChannel } from "./workflow-config";

export type ReportFormat = "xlsx" | "csv" | "summary";
export type ScheduleKind = "daily" | "weekly" | "monthly" | "interval";

export type ScheduledReportRecord = {
  id: string;
  app_id: string;
  label: string;
  table_name: string;
  slice_name: string;
  columns: string[];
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
