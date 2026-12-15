import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { AuthError } from "@/lib/auth-error";
import { authFailure, authJsonResponse } from "@/lib/auth-http-response";
import { assertSameOrigin, cookieToken } from "@/lib/auth-request";
import { IDENT } from "@/lib/columns";
import { protectedRequestIdentityOptions } from "@/lib/request-identity";
import {
  computeNextRunAt,
  ensureScheduledReportTables,
  executeScheduledReport,
  generateReportArtifact,
  hydrateReportLog,
  hydrateScheduledReport,
  withScheduledReportsPg,
} from "@/lib/scheduled-reports";
import type { LineCardStyle, ReportDateRange, ReportFormat, ScheduleKind } from "@/lib/scheduled-reports-types";
import { SystemRequestIdentity } from "@/lib/system-request-identity";
import { getSystemRuntime } from "@/lib/system-runtime";
import { NOTIFY_CHANNELS, type NotifyChannel } from "@/lib/workflow-config";

export const dynamic = "force-dynamic";

async function requireBuilder(request: Request, mutate: boolean) {
  if (mutate) assertSameOrigin(request);
  const token = cookieToken(request.headers.get("cookie"));
  if (!token) throw new AuthError("กรุณาเข้าสู่ระบบก่อนใช้งาน", 401);
  const runtime = await getSystemRuntime();
  const identity = new SystemRequestIdentity(runtime.database);
  const url = new URL(request.url);
  const resolved = await runtime.database.transaction((session) =>
    identity.resolveInSession(session, token, protectedRequestIdentityOptions(request, url))
  );
  if (!resolved.user) throw new AuthError("กรุณาเข้าสู่ระบบก่อนใช้งาน", 401);
  if (!resolved.application) throw new AuthError("กรุณาเลือกแอป", 400);
  if (!resolved.access.builder && !resolved.access.owner) {
    throw new AuthError("เฉพาะผู้พัฒนาแอปเท่านั้นที่จัดการรายงานตามเวลาได้", 403);
  }
  return { token, user: resolved.user, application: resolved.application };
}

export async function GET(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, false);
    const downloadId = new URL(request.url).searchParams.get("download") || "";

    if (downloadId) {
      const artifact = await withScheduledReportsPg(async (client) => {
        await ensureScheduledReportTables(client);
        const row = (
          await client.query(`SELECT * FROM _scheduled_reports WHERE id = $1 AND app_id = $2 LIMIT 1`, [
            downloadId,
            application.id,
          ])
        ).rows[0];
        if (!row) throw new AuthError("ไม่พบรายงานตามเวลานี้", 404);
        return generateReportArtifact(client, hydrateScheduledReport(row));
      });
      const bytes = artifact.buffer || Buffer.from(artifact.summaryText, "utf8");
      return new NextResponse(new Uint8Array(bytes), {
        status: 200,
        headers: {
          "Content-Type": artifact.mimeType,
          "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(artifact.filename)}`,
          "Cache-Control": "no-store",
        },
      });
    }

    const data = await withScheduledReportsPg(async (client) => {
      await ensureScheduledReportTables(client);
      const itemsRes = await client.query(
        `SELECT * FROM _scheduled_reports WHERE app_id = $1 ORDER BY created_at DESC`,
        [application.id]
      );
      const logsRes = await client.query(
        `SELECT * FROM _scheduled_report_logs WHERE app_id = $1 ORDER BY created_at DESC LIMIT 30`,
        [application.id]
      );
      return {
        items: itemsRes.rows.map(hydrateScheduledReport),
        logs: logsRes.rows.map(hydrateReportLog),
      };
    });

    return authJsonResponse(request, data, token);
  } catch (error) {
    return authFailure(error);
  }
}

export async function POST(request: Request) {
  try {
    const { token, user, application } = await requireBuilder(request, true);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;

    if (body.op === "run_now") {
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!id) throw new AuthError("กรุณาระบุรหัสรายงาน", 400);
      const result = await executeScheduledReport(id, application.id);
      return authJsonResponse(request, result, token, 200);
    }

    if (body.op === "preview") {
      const tableName = typeof body.table_name === "string" ? body.table_name.trim() : "";
      if (!IDENT.test(tableName)) throw new AuthError("กรุณาเลือกตารางข้อมูล", 400);
      const columns = Array.isArray(body.columns)
        ? [...new Set(body.columns.filter((c): c is string => typeof c === "string" && IDENT.test(c)))]
        : [];
      const dateColumn = typeof body.date_column === "string" && IDENT.test(body.date_column.trim()) ? body.date_column.trim() : "";
      const dateRange = (["all", "today", "yesterday", "this_week", "last_7_days", "this_month", "last_month"].includes(String(body.date_range))
        ? String(body.date_range)
        : "all") as ReportDateRange;
      const groupColumn = typeof body.group_column === "string" && IDENT.test(body.group_column.trim()) ? body.group_column.trim() : "";
      const customTemplate = typeof body.custom_template === "string" ? body.custom_template.slice(0, 3000) : "";
      const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 140) : "ตัวอย่างรายงาน";
      const subject = typeof body.subject === "string" ? body.subject.trim().slice(0, 200) : label;
      const lineCardStyle = (["receipt", "standard", "text"].includes(String(body.line_card_style))
        ? String(body.line_card_style)
        : "receipt") as LineCardStyle;
      const lineCardBadge = typeof body.line_card_badge === "string" ? body.line_card_badge.trim().slice(0, 40) : "REPORT";
      const lineCardColor = /^#[0-9a-f]{6}$/i.test(String(body.line_card_color || "")) ? String(body.line_card_color) : "#1DB446";
      const artifact = await withScheduledReportsPg(async (client) => {
        await ensureScheduledReportTables(client);
        return generateReportArtifact(client, {
          id: "preview",
          app_id: application.id,
          label,
          table_name: tableName,
          slice_name: "",
          columns,
          date_column: dateColumn,
          date_range: dateRange,
          group_column: groupColumn,
          custom_template: customTemplate,
          skip_if_empty: body.skip_if_empty === true,
          line_card_style: lineCardStyle,
          line_card_badge: lineCardBadge,
          line_card_color: lineCardColor,
          format: "summary",
          channel: "line",
          secret_key: "",
          targets: "",
          subject,
          schedule_kind: "daily",
          schedule_time: "08:00",
          schedule_day: 1,
          enabled: true,
          last_run_at: null,
          next_run_at: 0,
          last_status: "",
          last_error: "",
          created_by: user.id,
          created_at: Date.now(),
        });
      });
      return authJsonResponse(
        request,
        {
          ok: true,
          row_count: artifact.rowCount,
          summary_text: artifact.summaryText,
          receipt_card: artifact.receiptCard,
          would_skip: body.skip_if_empty === true && artifact.rowCount === 0,
        },
        token,
        200
      );
    }

    const label = typeof body.label === "string" ? body.label.trim().slice(0, 140) : "";
    if (!label) throw new AuthError("กรุณากรอกชื่อรายงาน", 400);
    const tableName = typeof body.table_name === "string" ? body.table_name.trim() : "";
    if (!IDENT.test(tableName)) throw new AuthError("กรุณาเลือกตารางข้อมูล", 400);
    const format = String(body.format || "xlsx") as ReportFormat;
    if (!["xlsx", "csv", "summary"].includes(format)) throw new AuthError("รูปแบบไฟล์รายงานไม่ถูกต้อง", 400);
    const channel = String(body.channel || "email") as NotifyChannel;
    if (!Object.hasOwn(NOTIFY_CHANNELS, channel)) throw new AuthError("ช่องทางการส่งรายงานไม่ถูกต้อง", 400);
    const secretKey = typeof body.secret_key === "string" ? body.secret_key.trim() : "";
    if (!secretKey || !/^[A-Z][A-Z0-9_]{1,63}$/.test(secretKey)) {
      throw new AuthError("ชื่อค่าลับไม่ถูกต้อง (ต้องเป็นตัวพิมพ์ใหญ่ เช่น RESEND_API_KEY, LINE_CHANNEL_TOKEN)", 400);
    }
    const targets = typeof body.targets === "string" ? body.targets.trim().slice(0, 1000) : "";
    if (!targets) throw new AuthError("กรุณาระบุผู้รับรายงาน (Email, LINE ID หรือ Telegram Chat ID)", 400);
    const subject = typeof body.subject === "string" ? body.subject.trim().slice(0, 200) : label;
    const scheduleKind = String(body.schedule_kind || "daily") as ScheduleKind;
    if (!["daily", "weekly", "monthly", "interval"].includes(scheduleKind)) {
      throw new AuthError("รูปแบบตารางเวลาไม่ถูกต้อง", 400);
    }
    const scheduleTime = typeof body.schedule_time === "string" && /^\d{1,2}:\d{2}$/.test(body.schedule_time.trim())
      ? body.schedule_time.trim()
      : "08:00";
    const scheduleDay = Number(body.schedule_day ?? 1);
    const columns = Array.isArray(body.columns)
      ? [...new Set(body.columns.filter((c): c is string => typeof c === "string" && IDENT.test(c)))]
      : [];
    const dateColumn = typeof body.date_column === "string" && IDENT.test(body.date_column.trim()) ? body.date_column.trim() : "";
    const dateRange = (["all", "today", "yesterday", "this_week", "last_7_days", "this_month", "last_month"].includes(String(body.date_range))
      ? String(body.date_range)
      : "all") as ReportDateRange;
    const groupColumn = typeof body.group_column === "string" && IDENT.test(body.group_column.trim()) ? body.group_column.trim() : "";
    const customTemplate = typeof body.custom_template === "string" ? body.custom_template.slice(0, 3000) : "";
    const skipIfEmpty = body.skip_if_empty === true;
    const lineCardStyle = (["receipt", "standard", "text"].includes(String(body.line_card_style))
      ? String(body.line_card_style)
      : "receipt") as LineCardStyle;
    const lineCardBadge = typeof body.line_card_badge === "string" && body.line_card_badge.trim() ? body.line_card_badge.trim().slice(0, 40) : "REPORT";
    const lineCardColor = /^#[0-9a-f]{6}$/i.test(String(body.line_card_color || "")) ? String(body.line_card_color) : "#1DB446";
    const enabled = body.enabled !== false;
    const now = Date.now();
    const nextRunAt = computeNextRunAt(scheduleKind, scheduleTime, scheduleDay, now);

    const created = await withScheduledReportsPg(async (client) => {
      await ensureScheduledReportTables(client);
      const id = randomUUID();
      await client.query(
        `INSERT INTO _scheduled_reports
          (id, app_id, label, table_name, slice_name, columns_json, date_column, date_range, group_column, custom_template, skip_if_empty,
           line_card_style, line_card_badge, line_card_color,
           format, channel, secret_key, targets, subject,
           schedule_kind, schedule_time, schedule_day, enabled, next_run_at, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26)`,
        [
          id,
          application.id,
          label,
          tableName,
          typeof body.slice_name === "string" ? body.slice_name.trim() : "",
          JSON.stringify(columns),
          dateColumn,
          dateRange,
          groupColumn,
          customTemplate,
          skipIfEmpty ? 1 : 0,
          lineCardStyle,
          lineCardBadge,
          lineCardColor,
          format,
          channel,
          secretKey,
          targets,
          subject,
          scheduleKind,
          scheduleTime,
          scheduleDay,
          enabled ? 1 : 0,
          nextRunAt,
          user.id,
          now,
        ]
      );
      const row = (await client.query(`SELECT * FROM _scheduled_reports WHERE id = $1`, [id])).rows[0];
      return hydrateScheduledReport(row);
    });

    return authJsonResponse(request, created, token, 201);
  } catch (error) {
    return authFailure(error);
  }
}

export async function PUT(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, true);
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const id = typeof body.id === "string" ? body.id.trim() : "";
    if (!id) throw new AuthError("กรุณาระบุรหัสรายงาน", 400);

    const updated = await withScheduledReportsPg(async (client) => {
      await ensureScheduledReportTables(client);
      const curRow = (
        await client.query(`SELECT * FROM _scheduled_reports WHERE id = $1 AND app_id = $2`, [id, application.id])
      ).rows[0];
      if (!curRow) throw new AuthError("ไม่พบรายงานตามเวลานี้", 404);
      const cur = hydrateScheduledReport(curRow);

      const label = typeof body.label === "string" && body.label.trim() ? body.label.trim().slice(0, 140) : cur.label;
      const format = (["xlsx", "csv", "summary"].includes(String(body.format)) ? String(body.format) : cur.format) as ReportFormat;
      const channel = (Object.hasOwn(NOTIFY_CHANNELS, String(body.channel)) ? String(body.channel) : cur.channel) as NotifyChannel;
      const secretKey = typeof body.secret_key === "string" && body.secret_key.trim() ? body.secret_key.trim() : cur.secret_key;
      const targets = typeof body.targets === "string" && body.targets.trim() ? body.targets.trim().slice(0, 1000) : cur.targets;
      const subject = typeof body.subject === "string" ? body.subject.trim().slice(0, 200) : cur.subject;
      const scheduleKind = (["daily", "weekly", "monthly", "interval"].includes(String(body.schedule_kind))
        ? String(body.schedule_kind)
        : cur.schedule_kind) as ScheduleKind;
      const scheduleTime = typeof body.schedule_time === "string" && /^\d{1,2}:\d{2}$/.test(body.schedule_time.trim())
        ? body.schedule_time.trim()
        : cur.schedule_time;
      const scheduleDay = body.schedule_day !== undefined ? Number(body.schedule_day) : cur.schedule_day;
      const columns = Array.isArray(body.columns)
        ? [...new Set(body.columns.filter((c): c is string => typeof c === "string" && IDENT.test(c)))]
        : cur.columns;
      const dateColumn =
        body.date_column !== undefined
          ? typeof body.date_column === "string" && IDENT.test(body.date_column.trim())
            ? body.date_column.trim()
            : ""
          : cur.date_column;
      const dateRange = (["all", "today", "yesterday", "this_week", "last_7_days", "this_month", "last_month"].includes(String(body.date_range))
        ? String(body.date_range)
        : cur.date_range) as ReportDateRange;
      const groupColumn =
        body.group_column !== undefined
          ? typeof body.group_column === "string" && IDENT.test(body.group_column.trim())
            ? body.group_column.trim()
            : ""
          : cur.group_column;
      const customTemplate =
        typeof body.custom_template === "string" ? body.custom_template.slice(0, 3000) : cur.custom_template;
      const skipIfEmpty = typeof body.skip_if_empty === "boolean" ? body.skip_if_empty : cur.skip_if_empty;
      const lineCardStyle = (["receipt", "standard", "text"].includes(String(body.line_card_style))
        ? String(body.line_card_style)
        : cur.line_card_style) as LineCardStyle;
      const lineCardBadge =
        typeof body.line_card_badge === "string" ? body.line_card_badge.trim().slice(0, 40) : cur.line_card_badge;
      const lineCardColor =
        typeof body.line_card_color === "string" && /^#[0-9a-f]{6}$/i.test(body.line_card_color.trim())
          ? body.line_card_color.trim()
          : cur.line_card_color;
      const enabled = typeof body.enabled === "boolean" ? body.enabled : cur.enabled;
      const nextRunAt = computeNextRunAt(scheduleKind, scheduleTime, scheduleDay, Date.now());

      await client.query(
        `UPDATE _scheduled_reports
         SET label=$1, columns_json=$2, date_column=$3, date_range=$4, group_column=$5, custom_template=$6, skip_if_empty=$7,
             line_card_style=$8, line_card_badge=$9, line_card_color=$10,
             format=$11, channel=$12, secret_key=$13, targets=$14, subject=$15,
             schedule_kind=$16, schedule_time=$17, schedule_day=$18, enabled=$19, next_run_at=$20
         WHERE id=$21 AND app_id=$22`,
        [
          label,
          JSON.stringify(columns),
          dateColumn,
          dateRange,
          groupColumn,
          customTemplate,
          skipIfEmpty ? 1 : 0,
          lineCardStyle,
          lineCardBadge,
          lineCardColor,
          format,
          channel,
          secretKey,
          targets,
          subject,
          scheduleKind,
          scheduleTime,
          scheduleDay,
          enabled ? 1 : 0,
          nextRunAt,
          id,
          application.id,
        ]
      );
      const row = (await client.query(`SELECT * FROM _scheduled_reports WHERE id = $1`, [id])).rows[0];
      return hydrateScheduledReport(row);
    });

    return authJsonResponse(request, updated, token);
  } catch (error) {
    return authFailure(error);
  }
}

export async function DELETE(request: Request) {
  try {
    const { token, application } = await requireBuilder(request, true);
    const id = new URL(request.url).searchParams.get("id") || "";
    if (!id) throw new AuthError("กรุณาระบุรหัสรายงาน", 400);
    await withScheduledReportsPg(async (client) => {
      await ensureScheduledReportTables(client);
      const res = await client.query(`DELETE FROM _scheduled_reports WHERE id = $1 AND app_id = $2`, [id, application.id]);
      if (!res.rowCount) throw new AuthError("ไม่พบรายงานตามเวลานี้", 404);
    });
    return authJsonResponse(request, { ok: true }, token);
  } catch (error) {
    return authFailure(error);
  }
}
