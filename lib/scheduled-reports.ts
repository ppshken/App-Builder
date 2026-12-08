import { randomUUID } from "node:crypto";
import net from "node:net";
import tls from "node:tls";
import ExcelJS from "exceljs";
import { Client } from "pg";
import { AuthError } from "./auth-error";
import { IDENT } from "./columns";
import { systemDatabaseConfiguration } from "./database-config";
import { parseNotifyTargets, resolveCentralSecret, sendChannelNotification } from "./notification-channels";
import type { ReportFormat, ScheduleKind, ScheduledReportLog, ScheduledReportRecord } from "./scheduled-reports-types";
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
      created_at BIGINT NOT NULL DEFAULT 0
    )
  `);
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
};

function escapeHtml(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function safeFileSlug(s: string) {
  const clean = s.replace(/[^a-zA-Z0-9ก-๙_-]+/g, "_").replace(/^_+|_+$/g, "");
  return (clean || "report").slice(0, 60);
}

export async function generateReportArtifact(client: Client, report: ScheduledReportRecord): Promise<ReportArtifact> {
  if (!IDENT.test(report.table_name)) throw new AuthError("ชื่อตารางรายงานไม่ถูกต้อง", 400);
  const colRes = await client.query(
    `SELECT name, label, type, is_virtual FROM _columns WHERE table_name = $1 ORDER BY pos, id`,
    [report.table_name]
  );
  const physCols = colRes.rows
    .filter((r) => Number(r.is_virtual) === 0)
    .map((r) => ({ name: String(r.name), label: String(r.label || r.name), type: String(r.type || "text") }));
  if (!physCols.length) throw new AuthError(`ไม่พบคอลัมน์ในตาราง ${report.table_name}`, 404);

  const selectedCols = report.columns.length
    ? report.columns
        .map((n) => physCols.find((c) => c.name === n))
        .filter((c): c is { name: string; label: string; type: string } => !!c)
    : physCols;
  const cols = selectedCols.length ? selectedCols : physCols;

  const selectSql = ["id", ...cols.map((c) => c.name)].map((n) => `"${n}"`).join(", ");
  const dataRes = await client.query(`SELECT ${selectSql} FROM "t_${report.table_name}" ORDER BY id DESC LIMIT 5000`);
  const rows = dataRes.rows as Record<string, unknown>[];
  const rowCount = rows.length;

  const thNow = new Date(Date.now() + 7 * 3600_000);
  const dateStamp = `${thNow.getUTCFullYear()}-${String(thNow.getUTCMonth() + 1).padStart(2, "0")}-${String(thNow.getUTCDate()).padStart(2, "0")}`;
  const timeStamp = `${dateStamp} ${String(thNow.getUTCHours()).padStart(2, "0")}:${String(thNow.getUTCMinutes()).padStart(2, "0")} น.`;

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

  const summaryText = [
    `รายงาน: ${report.label}`,
    `ข้อมูล ณ วันที่ ${timeStamp}`,
    `จำนวนทั้งหมด: ${rowCount.toLocaleString("th-TH")} รายการ`,
    ...(totals.length
      ? ["", "สรุปผลรวม:", ...totals.slice(0, 5).map((t) => `• ${t.label}: ${t.sum.toLocaleString("th-TH")}`)]
      : []),
    ...(previewLines.length ? ["", "รายการล่าสุด:", ...previewLines] : []),
  ].join("\n");

  const summaryHtml = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Tahoma, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
      <div style="background: #0f766e; color: #ffffff; padding: 16px 20px;">
        <div style="font-size: 17px; font-weight: 700;">${escapeHtml(report.subject || report.label)}</div>
        <div style="font-size: 12px; opacity: 0.9; margin-top: 4px;">ข้อมูล ณ ${escapeHtml(timeStamp)} · ทั้งหมด ${rowCount.toLocaleString("th-TH")} รายการ</div>
      </div>
      <div style="padding: 18px 20px; color: #1e293b; font-size: 14px; line-height: 1.6;">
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
    return { filename: `${baseName}.txt`, mimeType: "text/plain; charset=utf-8", buffer: null, rowCount, summaryText, summaryHtml };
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
    return { filename: `${baseName}.csv`, mimeType: "text/csv; charset=utf-8", buffer: buf, rowCount, summaryText, summaryHtml };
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
        const res = await sendChannelNotification({
          channel: report.channel,
          secretKey: report.secret_key,
          targets,
          title: subject,
          body: artifact.summaryText,
          lineFlex: report.channel === "line",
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
