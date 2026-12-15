import { randomUUID } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import ExcelJS from "exceljs";
import { Client } from "pg";
import { AuthError } from "./auth-error";
import { IDENT } from "./columns";
import { systemDatabaseConfiguration } from "./database-config";
import { evaluateExpression, references, type Value } from "./expression";
import { buildLineReceiptFlexBubble, parseReceiptCard, type ReceiptCardModel } from "./line-receipt-card";
import { parseNotifyTargets, resolveCentralSecret, sendChannelNotification } from "./notification-channels";
import type { LineCardStyle, ReportDateRange, ReportFormat, ScheduleKind, ScheduledReportLog, ScheduledReportRecord } from "./scheduled-reports-types";
import type { NotifyChannel } from "./workflow-config";

export async function withScheduledReportsPg<T>(fn: (client: Client) => Promise<T>): Promise<T> {
  const cfg = systemDatabaseConfiguration();
  const connStr = (cfg.provider === "postgresql" ? cfg.connectionString : "") || process.env.SYSTEM_DATABASE_URL || "";
  if (!connStr) throw new AuthError("รายงานอัตโนมัติตามเวลารองรับโหมด PostgreSQL", 500);
  const useSsl = /sslmode=(require|verify-ca|verify-full|prefer)/i.test(connStr);
  const client = new Client({
    connectionString: connStr,
    ssl: useSsl ? { rejectUnauthorized: false } : undefined,
    connectionTimeoutMillis: 5000,
  });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end().catch(() => {});
  }
}

export async function ensureScheduledReportTables(client: Client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS _scheduled_reports (
      id TEXT PRIMARY KEY,
      app_id TEXT NOT NULL,
      label TEXT NOT NULL,
      table_name TEXT NOT NULL,
      slice_name TEXT NOT NULL DEFAULT '',
      columns_json TEXT NOT NULL DEFAULT '[]',
      format TEXT NOT NULL DEFAULT 'xlsx',
      channel TEXT NOT NULL DEFAULT 'email',
      secret_key TEXT NOT NULL DEFAULT '',
      targets TEXT NOT NULL DEFAULT '',
      subject TEXT NOT NULL DEFAULT '',
      schedule_kind TEXT NOT NULL DEFAULT 'daily',
      schedule_time TEXT NOT NULL DEFAULT '08:00',
      schedule_day INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_run_at BIGINT,
      next_run_at BIGINT NOT NULL DEFAULT 0,
      last_status TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      created_by INTEGER NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL DEFAULT 0,
      date_column TEXT NOT NULL DEFAULT '',
      date_range TEXT NOT NULL DEFAULT 'all',
      group_column TEXT NOT NULL DEFAULT '',
      custom_template TEXT NOT NULL DEFAULT '',
      skip_if_empty INTEGER NOT NULL DEFAULT 0,
      line_card_style TEXT NOT NULL DEFAULT 'receipt',
      line_card_badge TEXT NOT NULL DEFAULT 'REPORT',
      line_card_color TEXT NOT NULL DEFAULT '#1DB446'
    )
  `);
  await client.query(`ALTER TABLE _scheduled_reports ADD COLUMN IF NOT EXISTS date_column TEXT NOT NULL DEFAULT ''`);
  await client.query(`ALTER TABLE _scheduled_reports ADD COLUMN IF NOT EXISTS date_range TEXT NOT NULL DEFAULT 'all'`);
  await client.query(`ALTER TABLE _scheduled_reports ADD COLUMN IF NOT EXISTS group_column TEXT NOT NULL DEFAULT ''`);
  await client.query(`ALTER TABLE _scheduled_reports ADD COLUMN IF NOT EXISTS custom_template TEXT NOT NULL DEFAULT ''`);
  await client.query(`ALTER TABLE _scheduled_reports ADD COLUMN IF NOT EXISTS skip_if_empty INTEGER NOT NULL DEFAULT 0`);
  await client.query(`ALTER TABLE _scheduled_reports ADD COLUMN IF NOT EXISTS line_card_style TEXT NOT NULL DEFAULT 'receipt'`);
  await client.query(`ALTER TABLE _scheduled_reports ADD COLUMN IF NOT EXISTS line_card_badge TEXT NOT NULL DEFAULT 'REPORT'`);
  await client.query(`ALTER TABLE _scheduled_reports ADD COLUMN IF NOT EXISTS line_card_color TEXT NOT NULL DEFAULT '#1DB446'`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS _scheduled_report_logs (
      id TEXT PRIMARY KEY,
      report_id TEXT NOT NULL,
      app_id TEXT NOT NULL,
      status TEXT NOT NULL,
      row_count INTEGER NOT NULL DEFAULT 0,
      message TEXT NOT NULL DEFAULT '',
      created_at BIGINT NOT NULL DEFAULT 0
    )
  `);
}

export function hydrateScheduledReport(r: Record<string, unknown>): ScheduledReportRecord {
  let columns: string[] = [];
  try {
    const parsed = JSON.parse(String(r.columns_json || "[]"));
    if (Array.isArray(parsed)) columns = parsed.filter((x): x is string => typeof x === "string" && IDENT.test(x));
  } catch {
    /* ignore */
  }
  return {
    id: String(r.id),
    app_id: String(r.app_id),
    label: String(r.label || ""),
    table_name: String(r.table_name || ""),
    slice_name: String(r.slice_name || ""),
    columns,
    date_column: typeof r.date_column === "string" && IDENT.test(r.date_column) ? r.date_column : "",
    date_range: (["all", "today", "yesterday", "this_week", "last_7_days", "this_month", "last_month"].includes(String(r.date_range))
      ? String(r.date_range)
      : "all") as ReportDateRange,
    group_column: typeof r.group_column === "string" && IDENT.test(r.group_column) ? r.group_column : "",
    custom_template: String(r.custom_template || ""),
    skip_if_empty: Number(r.skip_if_empty) === 1,
    line_card_style: (["receipt", "standard", "text"].includes(String(r.line_card_style))
      ? String(r.line_card_style)
      : "receipt") as LineCardStyle,
    line_card_badge: String(r.line_card_badge || "REPORT"),
    line_card_color: /^#[0-9a-f]{6}$/i.test(String(r.line_card_color || "")) ? String(r.line_card_color) : "#1DB446",
    format: (["xlsx", "csv", "summary"].includes(String(r.format)) ? String(r.format) : "xlsx") as ReportFormat,
    channel: (["email", "line", "telegram"].includes(String(r.channel)) ? String(r.channel) : "email") as NotifyChannel,
    secret_key: String(r.secret_key || ""),
    targets: String(r.targets || ""),
    subject: String(r.subject || ""),
    schedule_kind: (["daily", "weekly", "monthly", "interval"].includes(String(r.schedule_kind))
      ? String(r.schedule_kind)
      : "daily") as ScheduleKind,
    schedule_time: String(r.schedule_time || "08:00"),
    schedule_day: Number(r.schedule_day || 1),
    enabled: Number(r.enabled) !== 0,
    last_run_at: r.last_run_at != null ? Number(r.last_run_at) : null,
    next_run_at: Number(r.next_run_at || 0),
    last_status: String(r.last_status || ""),
    last_error: String(r.last_error || ""),
    created_by: Number(r.created_by || 0),
    created_at: Number(r.created_at || 0),
  };
}

export function hydrateReportLog(r: Record<string, unknown>): ScheduledReportLog {
  return {
    id: String(r.id),
    report_id: String(r.report_id),
    app_id: String(r.app_id),
    status: String(r.status || ""),
    row_count: Number(r.row_count || 0),
    message: String(r.message || ""),
    created_at: Number(r.created_at || 0),
  };
}

/** Computes the next run epoch ms in Thailand timezone (UTC+7). */
export function computeNextRunAt(kind: ScheduleKind, timeStr: string, day: number, fromMs = Date.now()): number {
  if (kind === "interval") {
    const mins = Math.max(5, Math.min(10080, Number.isFinite(day) ? Math.floor(day) : 60));
    return fromMs + mins * 60_000;
  }
  const m = /^(\d{1,2}):(\d{2})$/.exec((timeStr || "08:00").trim());
  const hh = m ? Math.min(23, Math.max(0, Number(m[1]))) : 8;
  const mm = m ? Math.min(59, Math.max(0, Number(m[2]))) : 0;

  // Shift to UTC+7 virtual wall-clock
  const TZ_OFFSET = 7 * 3600_000;
  const localNow = new Date(fromMs + TZ_OFFSET);
  const y = localNow.getUTCFullYear();
  const mo = localNow.getUTCMonth();
  const d = localNow.getUTCDate();

  let candLocal = Date.UTC(y, mo, d, hh, mm, 0, 0);
  if (kind === "daily") {
    if (candLocal <= fromMs + TZ_OFFSET) candLocal += 86400_000;
    return candLocal - TZ_OFFSET;
  }
  if (kind === "weekly") {
    const targetDow = Math.min(7, Math.max(1, day || 1)); // 1=Mon..7=Sun
    const curDow = localNow.getUTCDay() === 0 ? 7 : localNow.getUTCDay();
    let diff = targetDow - curDow;
    if (diff < 0 || (diff === 0 && candLocal <= fromMs + TZ_OFFSET)) diff += 7;
    return candLocal + diff * 86400_000 - TZ_OFFSET;
  }
  // monthly
  const targetDay = Math.min(28, Math.max(1, day || 1));
  let candMonth = Date.UTC(y, mo, targetDay, hh, mm, 0, 0);
  if (candMonth <= fromMs + TZ_OFFSET) {
    candMonth = Date.UTC(y, mo + 1, targetDay, hh, mm, 0, 0);
  }
  return candMonth - TZ_OFFSET;
}

type ReportArtifact = {
  filename: string;
  mimeType: string;
  buffer: Buffer | null;
  rowCount: number;
  summaryText: string;
  summaryHtml: string;
  receiptCard: ReceiptCardModel;
};

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function safeFileSlug(s: string) {
  const clean = s.replace(/[^a-zA-Z0-9ก-๙_-]+/g, "_").replace(/^_+|_+$/g, "");
  return (clean || "report").slice(0, 60);
}

function formatDateTh(iso: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso.slice(8, 10)}-${iso.slice(5, 7)}-${iso.slice(0, 4)}` : iso;
}

function isoDateUtc(y: number, m: number, d: number) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

function computeReportDateRange(range: ReportDateRange, nowMs = Date.now()): { start: string; end: string; label: string } | null {
  if (!range || range === "all") return null;
  const th = new Date(nowMs + 7 * 3600_000);
  const y = th.getUTCFullYear();
  const m = th.getUTCMonth() + 1;
  const d = th.getUTCDate();
  const dow = th.getUTCDay();

  if (range === "today") {
    const s = isoDateUtc(y, m, d);
    return { start: s, end: s, label: `วันนี้ (${formatDateTh(s)})` };
  }
  if (range === "yesterday") {
    const s = isoDateUtc(y, m, d - 1);
    return { start: s, end: s, label: `เมื่อวาน (${formatDateTh(s)})` };
  }
  if (range === "this_week") {
    const offset = dow === 0 ? 6 : dow - 1;
    const start = isoDateUtc(y, m, d - offset);
    const end = isoDateUtc(y, m, d - offset + 6);
    return { start, end, label: `สัปดาห์นี้ (${formatDateTh(start)} – ${formatDateTh(end)})` };
  }
  if (range === "last_7_days") {
    const start = isoDateUtc(y, m, d - 6);
    const end = isoDateUtc(y, m, d);
    return { start, end, label: `7 วันล่าสุด (${formatDateTh(start)} – ${formatDateTh(end)})` };
  }
  if (range === "this_month") {
    const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const start = isoDateUtc(y, m, 1);
    const end = isoDateUtc(y, m, lastDay);
    return { start, end, label: `เดือนนี้ (${formatDateTh(start)} – ${formatDateTh(end)})` };
  }
  if (range === "last_month") {
    const prevY = m === 1 ? y - 1 : y;
    const prevM = m === 1 ? 12 : m - 1;
    const lastDay = new Date(Date.UTC(prevY, prevM, 0)).getUTCDate();
    const start = isoDateUtc(prevY, prevM, 1);
    const end = isoDateUtc(prevY, prevM, lastDay);
    return { start, end, label: `เดือนที่แล้ว (${formatDateTh(start)} – ${formatDateTh(end)})` };
  }
  return null;
}

export async function generateReportArtifact(client: Client, report: ScheduledReportRecord): Promise<ReportArtifact> {
  if (!IDENT.test(report.table_name)) throw new AuthError("ชื่อตารางรายงานไม่ถูกต้อง", 400);
  const colRes = await client.query(
    `SELECT name, label, type, is_virtual, virtual_expr, ref_table FROM _columns WHERE table_name = $1 ORDER BY pos, id`,
    [report.table_name]
  );
  type ReportCol = { name: string; label: string; type: string; is_virtual: boolean; virtual_expr: string; ref_table: string };
  const allCols: ReportCol[] = colRes.rows.map((r) => ({
    name: String(r.name),
    label: String(r.label || r.name),
    type: String(r.type || "text"),
    is_virtual: Number(r.is_virtual) === 1,
    virtual_expr: String(r.virtual_expr || ""),
    ref_table: String(r.ref_table || ""),
  }));
  const physCols = allCols.filter((c) => !c.is_virtual);
  if (!physCols.length) throw new AuthError(`ไม่พบคอลัมน์ในตาราง ${report.table_name}`, 404);

  const selectedCols = report.columns.length
    ? report.columns.map((n) => allCols.find((c) => c.name === n)).filter((c): c is ReportCol => !!c)
    : physCols;
  const cols = selectedCols.length ? selectedCols : physCols;

  const dateCol =
    report.date_column && report.date_range !== "all"
      ? physCols.find((c) => c.name === report.date_column && ["date", "datetime"].includes(c.type))
      : undefined;
  const groupCol = report.group_column ? allCols.find((c) => c.name === report.group_column) : undefined;

  // Detect any dynamic column tokens in custom_template: {{group:col}}, {{sum:col}}, {{avg:col}}, {{min:col}}, {{max:col}}, {{count:col}}
  const dynColNames = new Set<string>();
  if (report.custom_template.trim()) {
    const tokenRe = /\{\{\s*(group|sum|avg|min|max|count)\s*:\s*([a-z][a-z0-9_]{0,60})\s*\}\}/gi;
    let m: RegExpExecArray | null;
    while ((m = tokenRe.exec(report.custom_template)) !== null) {
      const colName = m[2];
      if (allCols.some((c) => c.name === colName)) dynColNames.add(colName);
    }
  }

  // Resolve virtual column dependency order and required physical columns
  const neededVirtualOrder: ReportCol[] = [];
  const neededPhysNames = new Set<string>(["id"]);
  for (const c of cols) if (!c.is_virtual) neededPhysNames.add(c.name);
  if (groupCol && !groupCol.is_virtual) neededPhysNames.add(groupCol.name);
  for (const n of dynColNames) {
    const found = allCols.find((c) => c.name === n);
    if (found && !found.is_virtual) neededPhysNames.add(found.name);
  }
  const visitedV = new Set<string>();
  const visitingV = new Set<string>();
  const collectVirtual = (col: ReportCol) => {
    if (!col.is_virtual || visitedV.has(col.name) || visitingV.has(col.name)) return;
    visitingV.add(col.name);
    if (col.virtual_expr.trim()) {
      try {
        for (const dep of references(col.virtual_expr)) {
          const depCol = allCols.find((c) => c.name === dep);
          if (!depCol) continue;
          if (depCol.is_virtual) collectVirtual(depCol);
          else neededPhysNames.add(depCol.name);
        }
      } catch {
        /* ignore malformed formula during dep scan */
      }
    }
    visitingV.delete(col.name);
    visitedV.add(col.name);
    neededVirtualOrder.push(col);
  };
  for (const c of cols) if (c.is_virtual) collectVirtual(c);
  if (groupCol?.is_virtual) collectVirtual(groupCol);
  for (const n of dynColNames) {
    const found = allCols.find((c) => c.name === n);
    if (found?.is_virtual) collectVirtual(found);
  }

  const selectSql = [...neededPhysNames].map((n) => `"${n}"`).join(", ");

  const dateWindow = dateCol ? computeReportDateRange(report.date_range) : null;
  let whereSql = "";
  const queryParams: unknown[] = [];
  if (dateCol && dateWindow) {
    if (dateCol.type === "datetime") {
      whereSql = ` WHERE "${dateCol.name}" >= $1 AND "${dateCol.name}" <= $2`;
      queryParams.push(`${dateWindow.start}T00:00:00.000+07:00`, `${dateWindow.end}T23:59:59.999+07:00`);
    } else {
      whereSql = ` WHERE "${dateCol.name}" >= $1 AND "${dateCol.name}" <= $2`;
      queryParams.push(dateWindow.start, dateWindow.end);
    }
  }

  const dataRes = await client.query(
    `SELECT ${selectSql} FROM "t_${report.table_name}"${whereSql} ORDER BY id DESC LIMIT 5000`,
    queryParams
  );
  const rows = dataRes.rows as Record<string, unknown>[];

  // Evaluate requested virtual columns on fetched rows
  if (neededVirtualOrder.length > 0 && rows.length > 0) {
    const evalNow = new Date();
    for (const r of rows) {
      for (const vc of neededVirtualOrder) {
        if (!vc.virtual_expr.trim()) {
          r[vc.name] = null;
          continue;
        }
        try {
          r[vc.name] = evaluateExpression(vc.virtual_expr, r as Record<string, Value>, { now: evalNow });
        } catch {
          r[vc.name] = null;
        }
      }
    }
  }

  const rowCount = rows.length;

  const thNow = new Date(Date.now() + 7 * 3600_000);
  const dateStamp = `${thNow.getUTCFullYear()}-${String(thNow.getUTCMonth() + 1).padStart(2, "0")}-${String(thNow.getUTCDate()).padStart(2, "0")}`;
  const timeOnly = `${String(thNow.getUTCHours()).padStart(2, "0")}:${String(thNow.getUTCMinutes()).padStart(2, "0")} น.`;
  const timeStamp = `${formatDateTh(dateStamp)} ${timeOnly}`;
  const periodLabel = dateWindow ? dateWindow.label : "ข้อมูลทั้งหมด";

  // Helper to resolve labels & count groups for any column (Ref or User supported)
  let userLabelMapCache: Map<string, string> | null = null;
  const groupCountsCache = new Map<string, { label: string; count: number }[]>();
  const buildGroupCounts = async (col: ReportCol): Promise<{ label: string; count: number }[]> => {
    if (groupCountsCache.has(col.name)) return groupCountsCache.get(col.name)!;
    if (!rows.length) {
      groupCountsCache.set(col.name, []);
      return [];
    }
    const labelMap = new Map<string, string>();
    if (col.type === "ref" && col.ref_table && IDENT.test(col.ref_table)) {
      try {
        const refCols = (
          await client.query(
            `SELECT name, is_label, is_virtual FROM _columns WHERE table_name = $1 ORDER BY is_label DESC, pos ASC, id ASC`,
            [col.ref_table]
          )
        ).rows;
        const lblCol = refCols.find((c) => Number(c.is_virtual) === 0)?.name;
        if (lblCol && IDENT.test(String(lblCol))) {
          const refIds = [...new Set(rows.map((r) => r[col.name]).filter((v) => v != null && v !== "").map(String))];
          if (refIds.length) {
            const refRes = await client.query(
              `SELECT id::text AS k, "${String(lblCol)}"::text AS v FROM "t_${col.ref_table}" WHERE id::text = ANY($1::text[])`,
              [refIds]
            );
            for (const rr of refRes.rows) labelMap.set(String(rr.k), String(rr.v ?? rr.k));
          }
        }
      } catch {
        /* fallback to raw value */
      }
    } else if (col.type === "user") {
      if (!userLabelMapCache) {
        userLabelMapCache = new Map<string, string>();
        try {
          const uRes = await client.query(`SELECT id::text AS k, COALESCE(NULLIF(nickname,''), name) AS v FROM _users`);
          for (const ur of uRes.rows) userLabelMapCache.set(String(ur.k), String(ur.v || ur.k));
        } catch {
          /* fallback to raw value */
        }
      }
      for (const [k, v] of userLabelMapCache) labelMap.set(k, v);
    }

    const counts = new Map<string, number>();
    for (const r of rows) {
      const raw = r[col.name];
      const key = raw == null || raw === "" ? "ไม่ระบุ" : labelMap.get(String(raw)) || String(raw);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1]);
    const head = sorted.slice(0, 15).map(([label, count]) => ({ label, count }));
    if (sorted.length > 15) {
      const rest = sorted.slice(15).reduce((s, [, c]) => s + c, 0);
      head.push({ label: "อื่นๆ", count: rest });
    }
    groupCountsCache.set(col.name, head);
    return head;
  };

  const computeColMetric = (colName: string, op: "sum" | "avg" | "min" | "max" | "count"): string => {
    if (op === "count") {
      let c = 0;
      for (const r of rows) {
        const v = r[colName];
        if (v !== null && v !== undefined && String(v).trim() !== "") c++;
      }
      return c.toLocaleString("th-TH");
    }
    const nums: number[] = [];
    for (const r of rows) {
      const v = r[colName];
      if (v === null || v === undefined || v === "") continue;
      const n = Number(v);
      if (Number.isFinite(n)) nums.push(n);
    }
    if (!nums.length) return "0";
    let val = 0;
    if (op === "sum") val = nums.reduce((a, b) => a + b, 0);
    else if (op === "avg") val = nums.reduce((a, b) => a + b, 0) / nums.length;
    else if (op === "min") val = Math.min(...nums);
    else if (op === "max") val = Math.max(...nums);
    return (Math.round(val * 100) / 100).toLocaleString("th-TH");
  };

  const groupCounts = groupCol ? await buildGroupCounts(groupCol) : [];

  // Pre-compute any dynamic {{group:col}} blocks referenced in custom_template
  const dynGroupBlocks = new Map<string, string>();
  if (report.custom_template.trim()) {
    const grpRe = /\{\{\s*group\s*:\s*([a-z][a-z0-9_]{0,60})\s*\}\}/gi;
    let gm: RegExpExecArray | null;
    while ((gm = grpRe.exec(report.custom_template)) !== null) {
      const colName = gm[1];
      if (dynGroupBlocks.has(colName)) continue;
      const targetCol = allCols.find((c) => c.name === colName);
      if (!targetCol) continue;
      const list = await buildGroupCounts(targetCol);
      dynGroupBlocks.set(
        colName,
        list.length ? list.map((g) => `• ${g.label}: ${g.count.toLocaleString("th-TH")} รายการ`).join("\n") : "—"
      );
    }
  }

  // Compute numeric column sums for summary
  const numericTypes = new Set(["number", "decimal", "price", "percent", "rating"]);
  const totals: { label: string; sum: number }[] = [];
  for (const col of cols) {
    if (!numericTypes.has(col.type)) continue;
    let sum = 0;
    let hasNum = false;
    for (const r of rows) {
      const n = Number(r[col.name]);
      if (r[col.name] !== null && r[col.name] !== "" && Number.isFinite(n)) {
        sum += n;
        hasNum = true;
      }
    }
    if (hasNum) totals.push({ label: col.label, sum: Math.round(sum * 100) / 100 });
  }

  const previewLines = rows.slice(0, 5).map((r, idx) => {
    const snippet = cols
      .slice(0, 3)
      .map((c) => `${c.label}: ${r[c.name] ?? "-"}`)
      .join(" | ");
    return `${idx + 1}. ${snippet}`;
  });

  const groupsBlock = groupCounts.length
    ? groupCounts.map((g) => `• ${g.label}: ${g.count.toLocaleString("th-TH")} รายการ`).join("\n")
    : "";
  const totalsBlock = totals.length
    ? totals.slice(0, 6).map((t) => `• ${t.label}: ${t.sum.toLocaleString("th-TH")}`).join("\n")
    : "";
  const recentBlock = previewLines.join("\n");

  const defaultSummaryText = [
    `รายงาน: ${report.label}`,
    `ช่วงข้อมูล: ${periodLabel}`,
    `อัปเดตเมื่อ: ${timeStamp}`,
    `จำนวนทั้งหมด: ${rowCount.toLocaleString("th-TH")} รายการ`,
    ...(groupCol && groupCounts.length ? ["", `สรุปแยกตาม ${groupCol.label}:`, groupsBlock] : []),
    ...(totals.length ? ["", "สรุปผลรวม:", totalsBlock] : []),
    ...(previewLines.length ? ["", "รายการล่าสุด:", recentBlock] : []),
  ].join("\n");

  const summaryText = report.custom_template.trim()
    ? report.custom_template
        .replace(/\{\{\s*label\s*\}\}/gi, report.label)
        .replace(/\{\{\s*date\s*\}\}/gi, formatDateTh(dateStamp))
        .replace(/\{\{\s*time\s*\}\}/gi, timeOnly)
        .replace(/\{\{\s*period\s*\}\}/gi, periodLabel)
        .replace(/\{\{\s*count\s*\}\}/gi, rowCount.toLocaleString("th-TH"))
        .replace(/\{\{\s*groups\s*\}\}/gi, groupsBlock || "—")
        .replace(/\{\{\s*totals\s*\}\}/gi, totalsBlock || "—")
        .replace(/\{\{\s*recent\s*\}\}/gi, recentBlock || "—")
        .replace(/\{\{\s*group\s*:\s*([a-z][a-z0-9_]{0,60})\s*\}\}/gi, (_, colName: string) => dynGroupBlocks.get(colName) ?? "—")
        .replace(/\{\{\s*(sum|avg|min|max|count)\s*:\s*([a-z][a-z0-9_]{0,60})\s*\}\}/gi, (_, op: string, colName: string) => {
          if (!allCols.some((c) => c.name === colName)) return "—";
          return computeColMetric(colName, op.toLowerCase() as "sum" | "avg" | "min" | "max" | "count");
        })
        .trim()
    : defaultSummaryText;

  const receiptCard = parseReceiptCard(summaryText, {
    badge: report.line_card_badge || "REPORT",
    accentColor: report.line_card_color || "#1DB446",
    title: report.subject || report.label,
    subtitle: `${periodLabel} · ${rowCount.toLocaleString("th-TH")} รายการ`,
    footerLeft: "อัปเดตเมื่อ",
    footerRight: timeStamp,
  });

  const summaryHtml = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Tahoma, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
      <div style="background: #0f766e; color: #ffffff; padding: 16px 20px;">
        <div style="font-size: 17px; font-weight: 700;">${escapeHtml(report.subject || report.label)}</div>
        <div style="font-size: 12px; opacity: 0.9; margin-top: 4px;">${escapeHtml(periodLabel)} · อัปเดต ${escapeHtml(timeStamp)} · ทั้งหมด ${rowCount.toLocaleString("th-TH")} รายการ</div>
      </div>
      <div style="padding: 18px 20px; color: #1e293b; font-size: 14px; line-height: 1.6;">
        ${
          groupCol && groupCounts.length
            ? `<div style="margin-bottom: 14px; padding: 12px; background: #eff6ff; border-radius: 8px; border: 1px solid #bfdbfe;">
                <strong style="color: #1d4ed8;">สรุปแยกตาม ${escapeHtml(groupCol.label)}</strong>
                <ul style="margin: 6px 0 0; padding-left: 18px;">
                  ${groupCounts.map((g) => `<li>${escapeHtml(g.label)}: <strong>${g.count.toLocaleString("th-TH")}</strong> รายการ</li>`).join("")}
                </ul>
              </div>`
            : ""
        }
        ${
          totals.length
            ? `<div style="margin-bottom: 14px; padding: 12px; background: #f0fdfa; border-radius: 8px; border: 1px solid #99f6e4;">
                <strong style="color: #0f766e;">สรุปผลรวมตัวเลข</strong>
                <ul style="margin: 6px 0 0; padding-left: 18px;">
                  ${totals.slice(0, 6).map((t) => `<li>${escapeHtml(t.label)}: <strong>${t.sum.toLocaleString("th-TH")}</strong></li>`).join("")}
                </ul>
              </div>`
            : ""
        }
        ${
          rows.length
            ? `<table style="width: 100%; border-collapse: collapse; font-size: 13px;">
                <thead>
                  <tr style="background: #f1f5f9;">
                    ${cols.slice(0, 5).map((c) => `<th style="text-align: left; padding: 8px; border-bottom: 1px solid #cbd5e1;">${escapeHtml(c.label)}</th>`).join("")}
                  </tr>
                </thead>
                <tbody>
                  ${rows
                    .slice(0, 10)
                    .map(
                      (r) =>
                        `<tr>${cols
                          .slice(0, 5)
                          .map((c) => `<td style="padding: 7px 8px; border-bottom: 1px solid #e2e8f0;">${escapeHtml(String(r[c.name] ?? "—"))}</td>`)
                          .join("")}</tr>`
                    )
                    .join("")}
                </tbody>
              </table>
              ${rows.length > 10 ? `<p style="font-size: 12px; color: #64748b; margin-top: 8px;">แสดงตัวอย่าง 10 จาก ${rowCount.toLocaleString("th-TH")} รายการ (ดูข้อมูลครบทั้งหมดในไฟล์แนบ)</p>` : ""}`
            : `<p style="color: #64748b;">ยังไม่มีข้อมูลในตารางนี้</p>`
        }
      </div>
    </div>`;

  const baseName = `${safeFileSlug(report.label)}_${dateStamp}`;

  if (report.format === "summary") {
    return { filename: `${baseName}.txt`, mimeType: "text/plain; charset=utf-8", buffer: null, rowCount, summaryText, summaryHtml, receiptCard };
  }

  if (report.format === "csv") {
    const escCsv = (v: unknown) => {
      const s = v === null || v === undefined ? "" : String(v);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = [
      cols.map((c) => escCsv(c.label)).join(","),
      ...rows.map((r) => cols.map((c) => escCsv(r[c.name])).join(",")),
    ];
    const buf = Buffer.from("\uFEFF" + lines.join("\r\n"), "utf8");
    return { filename: `${baseName}.csv`, mimeType: "text/csv; charset=utf-8", buffer: buf, rowCount, summaryText, summaryHtml, receiptCard };
  }

  // Default: Excel (.xlsx) via ExcelJS
  const wb = new ExcelJS.Workbook();
  wb.creator = "App-Builder";
  wb.created = new Date();
  const ws = wb.addWorksheet(report.label.slice(0, 30) || "Report");
  ws.columns = cols.map((c) => ({ header: c.label, key: c.name, width: Math.max(14, Math.min(36, c.label.length + 6)) }));
  const headerRow = ws.getRow(1);
  headerRow.font = { bold: true, color: { argb: "FFFFFFFF" } };
  headerRow.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F766E" } };
  headerRow.alignment = { vertical: "middle", horizontal: "left" };
  headerRow.height = 24;

  for (const r of rows) {
    const rowObj: Record<string, unknown> = {};
    for (const c of cols) {
      const val = r[c.name];
      rowObj[c.name] = c.type === "yesno" ? (Number(val) === 1 || val === true ? "ใช่" : "ไม่ใช่") : val ?? "";
    }
    ws.addRow(rowObj);
  }
  ws.views = [{ state: "frozen", ySplit: 1 }];
  const arrayBuf = await wb.xlsx.writeBuffer();
  return {
    filename: `${baseName}.xlsx`,
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: Buffer.from(arrayBuf),
    rowCount,
    summaryText,
    summaryHtml,
    receiptCard,
  };
}

async function sendEmailWithAttachment(
  secret: string,
  from: string,
  to: string[],
  subject: string,
  html: string,
  text: string,
  attachment: { filename: string; mimeType: string; buffer: Buffer } | null
) {
  if (secret.startsWith("smtp://") || secret.startsWith("smtps://")) {
    const u = new URL(secret);
    const host = u.hostname;
    const port = Number(u.port || (u.protocol === "smtps:" ? 465 : 587));
    const user = decodeURIComponent(u.username || "");
    const pass = decodeURIComponent(u.password || "");
    const fromAddr = from || user;
    if (!fromAddr) throw new Error("ไม่พบอีเมลผู้ส่ง (EMAIL_FROM หรือ username ใน SMTP_URL)");

    const boundary = `----=_Part_${randomUUID().replace(/-/g, "")}`;
    const encodedSubject = `=?UTF-8?B?${Buffer.from(subject, "utf8").toString("base64")}?=`;
    const parts = [
      `From: ${fromAddr}`,
      `To: ${to.join(", ")}`,
      `Subject: ${encodedSubject}`,
      `MIME-Version: 1.0`,
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      ``,
      `--${boundary}`,
      `Content-Type: text/html; charset=UTF-8`,
      `Content-Transfer-Encoding: base64`,
      ``,
      Buffer.from(html, "utf8").toString("base64"),
    ];
    if (attachment) {
      parts.push(
        `--${boundary}`,
        `Content-Type: ${attachment.mimeType}; name="${attachment.filename}"`,
        `Content-Disposition: attachment; filename="${attachment.filename}"`,
        `Content-Transfer-Encoding: base64`,
        ``,
        attachment.buffer.toString("base64")
      );
    }
    parts.push(`--${boundary}--`, `.`);
    const mimeBody = parts.join("\r\n");

    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => {
        socket.destroy();
        reject(new Error("SMTP timeout"));
      }, 20000);
      let socket: net.Socket | tls.TLSSocket =
        u.protocol === "smtps:" ? tls.connect({ host, port, servername: host }) : net.connect({ host, port });
      let buf = "";
      let step = 0;
      let rcptIdx = 0;
      const done = (err?: Error) => {
        clearTimeout(timeout);
        socket.removeAllListeners();
        socket.end();
        if (err) reject(err);
        else resolve();
      };
      const send = (line: string) => socket.write(line + "\r\n");
      const onData = (chunk: Buffer) => {
        buf += chunk.toString("utf8");
        const lines = buf.split("\r\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          if (!line || /^\d{3}-/.test(line)) continue;
          const code = Number(line.slice(0, 3));
          if (!Number.isFinite(code) || code >= 400) return done(new Error(`SMTP ${line.slice(0, 160)}`));
          if (step === 0 && code === 220) {
            step = 1;
            send("EHLO app-builder.local");
          } else if (step === 1 && code === 250) {
            if (u.protocol === "smtp:" && port === 587 && !(socket instanceof tls.TLSSocket)) {
              step = 2;
              send("STARTTLS");
            } else if (user) {
              step = 3;
              send("AUTH LOGIN");
            } else {
              step = 6;
              send(`MAIL FROM:<${fromAddr}>`);
            }
          } else if (step === 2 && code === 220) {
            socket.removeListener("data", onData);
            socket = tls.connect({ socket, servername: host }, () => {
              step = 1;
              send("EHLO app-builder.local");
            });
            socket.on("data", onData);
            socket.on("error", (err) => done(err));
          } else if (step === 3 && code === 334) {
            step = 4;
            send(Buffer.from(user).toString("base64"));
          } else if (step === 4 && code === 334) {
            step = 5;
            send(Buffer.from(pass).toString("base64"));
          } else if (step === 5 && code === 235) {
            step = 6;
            send(`MAIL FROM:<${fromAddr}>`);
          } else if (step === 6 && code === 250) {
            step = 7;
            rcptIdx = 0;
            send(`RCPT TO:<${to[rcptIdx++]}>`);
          } else if (step === 7 && code === 250) {
            if (rcptIdx < to.length) send(`RCPT TO:<${to[rcptIdx++]}>`);
            else {
              step = 8;
              send("DATA");
            }
          } else if (step === 8 && code === 354) {
            step = 9;
            send(mimeBody);
          } else if (step === 9 && code === 250) {
            step = 10;
            send("QUIT");
            done();
          }
        }
      };
      socket.on("data", onData);
      socket.on("error", (err) => done(err));
    });
    return;
  }

  // Resend API
  const payload: Record<string, unknown> = { from, to, subject, html, text };
  if (attachment) {
    payload.attachments = [{ filename: attachment.filename, content: attachment.buffer.toString("base64") }];
  }
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Resend API (${res.status}): ${errText.slice(0, 200)}`);
  }
}

async function sendTelegramDocument(token: string, chatIds: string[], caption: string, filename: string, buffer: Buffer, mimeType: string) {
  for (const chatId of chatIds) {
    const form = new FormData();
    form.set("chat_id", chatId);
    form.set("caption", caption.slice(0, 1000));
    form.set("document", new Blob([new Uint8Array(buffer)], { type: mimeType }), filename);
    const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendDocument`, {
      method: "POST",
      body: form,
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`Telegram sendDocument (${res.status}): ${errText.slice(0, 200)}`);
    }
  }
}

export async function executeScheduledReport(reportId: string, appId?: string) {
  return withScheduledReportsPg(async (client) => {
    await ensureScheduledReportTables(client);
    const row = (
      await client.query(
        appId
          ? `SELECT * FROM _scheduled_reports WHERE id = $1 AND app_id = $2 LIMIT 1`
          : `SELECT * FROM _scheduled_reports WHERE id = $1 LIMIT 1`,
        appId ? [reportId, appId] : [reportId]
      )
    ).rows[0];
    if (!row) throw new AuthError("ไม่พบรายงานตามเวลานี้", 404);
    const report = hydrateScheduledReport(row);
    const now = Date.now();
    const nextRun = computeNextRunAt(report.schedule_kind, report.schedule_time, report.schedule_day, now);

    let rowCount = 0;
    try {
      const artifact = await generateReportArtifact(client, report);
      rowCount = artifact.rowCount;
      if (report.skip_if_empty && rowCount === 0) {
        const skipMsg = "ข้ามการส่งเนื่องจากไม่มีข้อมูลในช่วงที่กำหนด (0 รายการ)";
        await client.query(
          `UPDATE _scheduled_reports SET last_run_at = $1, next_run_at = $2, last_status = 'skipped', last_error = '' WHERE id = $3`,
          [now, nextRun, report.id]
        );
        await client.query(
          `INSERT INTO _scheduled_report_logs (id, report_id, app_id, status, row_count, message, created_at) VALUES ($1,$2,$3,'skipped',0,$4,$5)`,
          [randomUUID(), report.id, report.app_id, skipMsg, now]
        );
        return { ok: true, row_count: 0, message: skipMsg, filename: artifact.filename };
      }
      const targets = parseNotifyTargets(report.targets);
      if (!targets.length) throw new AuthError("ยังไม่ได้ระบุผู้รับรายงาน", 400);
      const secret = await resolveCentralSecret(report.secret_key);
      if (!secret) {
        throw new AuthError(`ไม่พบค่าลับ "${report.secret_key}" ในคลังค่าลับ (Global Secrets Vault) หรือ .env.local`, 409);
      }

      const subject = report.subject || `${report.label} (${rowCount} รายการ)`;
      if (report.channel === "email") {
        const emails = targets.filter((t) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t));
        if (!emails.length) throw new AuthError("รูปแบบอีเมลผู้รับไม่ถูกต้อง", 400);
        const from = (await resolveCentralSecret("EMAIL_FROM")) || process.env.EMAIL_FROM || "onboarding@resend.dev";
        await sendEmailWithAttachment(
          secret,
          secret.startsWith("smtp") && from === "onboarding@resend.dev" ? "" : from,
          emails,
          subject,
          artifact.summaryHtml,
          artifact.summaryText,
          artifact.buffer ? { filename: artifact.filename, mimeType: artifact.mimeType, buffer: artifact.buffer } : null
        );
      } else if (report.channel === "telegram" && artifact.buffer) {
        await sendTelegramDocument(secret, targets, artifact.summaryText, artifact.filename, artifact.buffer, artifact.mimeType);
      } else {
        const useLineFlex = report.channel === "line" && report.line_card_style !== "text";
        const useReceipt = report.channel === "line" && report.line_card_style === "receipt";
        const res = await sendChannelNotification({
          channel: report.channel,
          secretKey: report.secret_key,
          targets,
          title: subject,
          body: artifact.summaryText,
          lineFlex: useLineFlex,
          ...(useReceipt ? { lineFlexContents: buildLineReceiptFlexBubble(artifact.receiptCard) } : {}),
        });
        if (!res.ok) throw new Error(res.errors[0] || "ส่งรายงานไม่สำเร็จ");
      }

      const okMsg = `ส่งรายงาน ${artifact.filename} (${rowCount} รายการ) ทาง ${report.channel.toUpperCase()} ไปยัง ${targets.length} ปลายทางสำเร็จ`;
      await client.query(
        `UPDATE _scheduled_reports SET last_run_at = $1, next_run_at = $2, last_status = 'succeeded', last_error = '' WHERE id = $3`,
        [now, nextRun, report.id]
      );
      await client.query(
        `INSERT INTO _scheduled_report_logs (id, report_id, app_id, status, row_count, message, created_at) VALUES ($1,$2,$3,'succeeded',$4,$5,$6)`,
        [randomUUID(), report.id, report.app_id, rowCount, okMsg, now]
      );
      return { ok: true, row_count: rowCount, message: okMsg, filename: artifact.filename };
    } catch (err) {
      const msg = (err as Error).message || "ส่งรายงานไม่สำเร็จ";
      await client.query(
        `UPDATE _scheduled_reports SET last_run_at = $1, next_run_at = $2, last_status = 'failed', last_error = $3 WHERE id = $4`,
        [now, nextRun, msg.slice(0, 500), report.id]
      );
      await client.query(
        `INSERT INTO _scheduled_report_logs (id, report_id, app_id, status, row_count, message, created_at) VALUES ($1,$2,$3,'failed',$4,$5,$6)`,
        [randomUUID(), report.id, report.app_id, rowCount, msg.slice(0, 500), now]
      );
      throw err;
    }
  });
}

let reportWorkerStarted = false;
export function startScheduledReportWorker() {
  if (reportWorkerStarted) return;
  reportWorkerStarted = true;
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const dueIds = await withScheduledReportsPg(async (client) => {
        await ensureScheduledReportTables(client);
        const res = await client.query(
          `SELECT id FROM _scheduled_reports WHERE enabled = 1 AND next_run_at > 0 AND next_run_at <= $1 LIMIT 10`,
          [Date.now()]
        );
        return res.rows.map((r) => String(r.id));
      });
      for (const id of dueIds) {
        try {
          await executeScheduledReport(id);
        } catch (err) {
          console.error("Scheduled report error:", id, (err as Error).message);
        }
      }
    } catch {
      /* ignore transient DB errors */
    } finally {
      running = false;
    }
  };
  const timer = setInterval(() => void tick(), 60_000);
  timer.unref?.();
}
