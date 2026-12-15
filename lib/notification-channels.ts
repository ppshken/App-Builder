import net from "node:net";
import tls from "node:tls";
import { Client } from "pg";
import { AuthError } from "./auth-error";
import { systemDatabaseConfiguration } from "./database-config";
import type { NotifyChannel } from "./workflow-config";

export type NotificationInput = {
  channel: NotifyChannel;
  secretKey: string;
  targets: string[];
  title: string;
  body: string;
  actionUrl?: string;
  lineFlex?: boolean;
  lineFlexContents?: Record<string, unknown>;
};

export type NotificationResult = {
  ok: boolean;
  channel: NotifyChannel;
  sent: number;
  failed: number;
  errors: string[];
};

const BLOCKED_SECRET_KEYS = new Set(["NOCODE_API_CREDENTIALS", "NOCODE_PUSH_PRIVATE_KEY", "SYSTEM_BACKUP_KEY"]);

export function parseNotifyTargets(raw: unknown): string[] {
  const parts: string[] = [];
  const push = (v: unknown) => {
    if (v === null || v === undefined) return;
    if (Array.isArray(v)) {
      v.forEach(push);
      return;
    }
    const text = String(v).trim();
    if (!text) return;
    for (const piece of text.split(/[,;\n]+/)) {
      const clean = piece.trim();
      if (clean && !parts.includes(clean)) parts.push(clean);
    }
  };
  push(raw);
  return parts.slice(0, 50);
}

export async function resolveCentralSecret(key: string): Promise<string> {
  const cleanKey = key.trim();
  if (!cleanKey || !/^[A-Z][A-Z0-9_]{1,63}$/.test(cleanKey) || BLOCKED_SECRET_KEYS.has(cleanKey)) {
    return "";
  }
  const cfg = systemDatabaseConfiguration();
  const connStr = (cfg.provider === "postgresql" ? cfg.connectionString : "") || process.env.SYSTEM_DATABASE_URL || "";
  if (connStr) {
    const useSsl = /sslmode=(require|verify-ca|verify-full|prefer)/i.test(connStr);
    const client = new Client({
      connectionString: connStr,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
      connectionTimeoutMillis: 4000,
    });
    try {
      await client.connect();
      const res = await client.query(`SELECT value FROM _central_secrets WHERE key = $1 LIMIT 1`, [cleanKey]);
      const val = res.rows[0]?.value;
      if (typeof val === "string" && val.trim()) return val.trim();
    } catch {
      /* fallback to env */
    } finally {
      await client.end().catch(() => {});
    }
  }
  return (process.env[cleanKey] || "").trim();
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function safeHttpsUrl(url?: string): string {
  if (!url) return "";
  try {
    const u = new URL(url);
    if (u.protocol === "https:" || u.protocol === "http:") return u.href;
  } catch {
    /* ignore */
  }
  return "";
}

async function sendLineTarget(
  token: string,
  to: string,
  title: string,
  body: string,
  actionUrl: string,
  useFlex: boolean,
  flexContents?: Record<string, unknown>
) {
  const safeUrl = safeHttpsUrl(actionUrl);
  const messages = useFlex
    ? [
        {
          type: "flex",
          altText: `${title ? title + ": " : ""}${body}`.slice(0, 400),
          contents: flexContents || {
            type: "bubble",
            size: "mega",
            header: {
              type: "box",
              layout: "vertical",
              backgroundColor: "#0f766e",
              paddingAll: "14px",
              contents: [
                {
                  type: "text",
                  text: (title || "แจ้งเตือนจากระบบ").slice(0, 120),
                  color: "#ffffff",
                  weight: "bold",
                  size: "md",
                  wrap: true,
                },
              ],
            },
            body: {
              type: "box",
              layout: "vertical",
              paddingAll: "16px",
              spacing: "sm",
              contents: [
                {
                  type: "text",
                  text: body.slice(0, 2000),
                  size: "sm",
                  color: "#1e293b",
                  wrap: true,
                },
              ],
            },
            ...(safeUrl && safeUrl.startsWith("https://")
              ? {
                  footer: {
                    type: "box",
                    layout: "vertical",
                    paddingAll: "12px",
                    contents: [
                      {
                        type: "button",
                        style: "primary",
                        color: "#0f766e",
                        height: "sm",
                        action: {
                          type: "uri",
                          label: "เปิดดูรายการ",
                          uri: safeUrl,
                        },
                      },
                    ],
                  },
                }
              : {}),
          },
        },
      ]
    : [
        {
          type: "text",
          text: [title ? `🔔 ${title}` : "", body, safeUrl ? `\n🔗 ${safeUrl}` : ""].filter(Boolean).join("\n").slice(0, 4900),
        },
      ];

  const res = await fetch("https://api.line.me/v2/bot/message/push", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ to, messages }),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`LINE API (${res.status}): ${errText.slice(0, 200)}`);
  }
}

async function sendTelegramTarget(token: string, chatId: string, title: string, body: string, actionUrl: string) {
  const safeUrl = safeHttpsUrl(actionUrl);
  const text = [title ? `<b>${escapeHtml(title)}</b>` : "", escapeHtml(body)].filter(Boolean).join("\n\n").slice(0, 4000);
  const payload: Record<string, unknown> = {
    chat_id: chatId,
    text,
    parse_mode: "HTML",
    disable_web_page_preview: true,
  };
  if (safeUrl) {
    payload.reply_markup = {
      inline_keyboard: [[{ text: "เปิดดูรายการ", url: safeUrl }]],
    };
  }
  const res = await fetch(`https://api.telegram.org/bot${encodeURIComponent(token)}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(12000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Telegram API (${res.status}): ${errText.slice(0, 200)}`);
  }
}

async function sendResendEmail(apiKey: string, from: string, to: string[], subject: string, html: string, text: string) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({ from, to, subject, html, text }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Resend API (${res.status}): ${errText.slice(0, 200)}`);
  }
}

async function sendSmtpEmail(smtpUrl: string, from: string, to: string[], subject: string, html: string) {
  const u = new URL(smtpUrl);
  if (u.protocol !== "smtp:" && u.protocol !== "smtps:") {
    throw new Error("SMTP URL ต้องขึ้นต้นด้วย smtp:// หรือ smtps://");
  }
  const host = u.hostname;
  const port = Number(u.port || (u.protocol === "smtps:" ? 465 : 587));
  const user = decodeURIComponent(u.username || "");
  const pass = decodeURIComponent(u.password || "");
  const fromAddr = from || user;
  if (!fromAddr) throw new Error("ไม่พบอีเมลผู้ส่ง (EMAIL_FROM หรือ username ใน SMTP_URL)");

  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error("SMTP connection timeout"));
    }, 15000);

    let socket: net.Socket | tls.TLSSocket =
      u.protocol === "smtps:"
        ? tls.connect({ host, port, servername: host })
        : net.connect({ host, port });

    let buffer = "";
    let step = 0;
    let rcptIdx = 0;

    const cleanup = (err?: Error) => {
      clearTimeout(timeout);
      socket.removeAllListeners();
      socket.end();
      if (err) reject(err);
      else resolve();
    };

    const sendLine = (line: string) => {
      socket.write(line + "\r\n");
    };

    const onData = (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\r\n");
      buffer = lines.pop() || "";
      for (const line of lines) {
        if (!line) continue;
        // Multi-line SMTP response continues when 4th char is '-'
        if (/^\d{3}-/.test(line)) continue;
        const code = Number(line.slice(0, 3));
        if (!Number.isFinite(code) || code >= 400) {
          return cleanup(new Error(`SMTP ${line.slice(0, 160)}`));
        }
        try {
          if (step === 0 && code === 220) {
            step = 1;
            sendLine("EHLO app-builder.local");
          } else if (step === 1 && code === 250) {
            if (u.protocol === "smtp:" && port === 587 && !(socket instanceof tls.TLSSocket)) {
              step = 2;
              sendLine("STARTTLS");
            } else if (user) {
              step = 3;
              sendLine("AUTH LOGIN");
            } else {
              step = 6;
              sendLine(`MAIL FROM:<${fromAddr}>`);
            }
          } else if (step === 2 && code === 220) {
            socket.removeListener("data", onData);
            socket = tls.connect({ socket, servername: host }, () => {
              step = 1;
              sendLine("EHLO app-builder.local");
            });
            socket.on("data", onData);
            socket.on("error", (err) => cleanup(err));
          } else if (step === 3 && code === 334) {
            step = 4;
            sendLine(Buffer.from(user).toString("base64"));
          } else if (step === 4 && code === 334) {
            step = 5;
            sendLine(Buffer.from(pass).toString("base64"));
          } else if (step === 5 && code === 235) {
            step = 6;
            sendLine(`MAIL FROM:<${fromAddr}>`);
          } else if (step === 6 && code === 250) {
            step = 7;
            rcptIdx = 0;
            sendLine(`RCPT TO:<${to[rcptIdx++]}>`);
          } else if (step === 7 && code === 250) {
            if (rcptIdx < to.length) {
              sendLine(`RCPT TO:<${to[rcptIdx++]}>`);
            } else {
              step = 8;
              sendLine("DATA");
            }
          } else if (step === 8 && code === 354) {
            step = 9;
            const encodedSubject = `=?UTF-8?B?${Buffer.from(subject, "utf8").toString("base64")}?=`;
            const bodyB64 = Buffer.from(html, "utf8").toString("base64");
            const msg = [
              `From: ${fromAddr}`,
              `To: ${to.join(", ")}`,
              `Subject: ${encodedSubject}`,
              `MIME-Version: 1.0`,
              `Content-Type: text/html; charset=UTF-8`,
              `Content-Transfer-Encoding: base64`,
              ``,
              bodyB64,
              `.`,
            ].join("\r\n");
            sendLine(msg);
          } else if (step === 9 && code === 250) {
            step = 10;
            sendLine("QUIT");
            cleanup();
          }
        } catch (err) {
          cleanup(err as Error);
        }
      }
    };

    socket.on("data", onData);
    socket.on("error", (err) => cleanup(err));
  });
}

export async function sendChannelNotification(input: NotificationInput): Promise<NotificationResult> {
  const targets = parseNotifyTargets(input.targets);
  if (!targets.length) {
    throw new AuthError("ไม่พบผู้รับ (Target) สำหรับส่งแจ้งเตือน", 400);
  }
  const secret = await resolveCentralSecret(input.secretKey);
  if (!secret) {
    throw new AuthError(
      `ไม่พบค่าลับ "${input.secretKey}" กรุณาเพิ่มใน การจัดการข้อมูลส่วนกลาง > คลังค่าลับ (Global Secrets Vault) หรือ .env.local`,
      409
    );
  }

  const title = (input.title || "การแจ้งเตือนจาก App-Builder").trim().slice(0, 200);
  const body = (input.body || "").trim().slice(0, 4000);
  const actionUrl = safeHttpsUrl(input.actionUrl);

  let sent = 0;
  let failed = 0;
  const errors: string[] = [];

  if (input.channel === "line") {
    for (const to of targets) {
      try {
        await sendLineTarget(secret, to, title, body, actionUrl, !!input.lineFlex, input.lineFlexContents);
        sent++;
      } catch (e) {
        failed++;
        errors.push((e as Error).message);
      }
    }
  } else if (input.channel === "telegram") {
    for (const chatId of targets) {
      try {
        await sendTelegramTarget(secret, chatId, title, body, actionUrl);
        sent++;
      } catch (e) {
        failed++;
        errors.push((e as Error).message);
      }
    }
  } else if (input.channel === "email") {
    const validEmails = targets.filter((t) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t));
    if (!validEmails.length) {
      throw new AuthError("รูปแบบอีเมลผู้รับไม่ถูกต้อง", 400);
    }
    const emailFrom = (await resolveCentralSecret("EMAIL_FROM")) || process.env.EMAIL_FROM || "onboarding@resend.dev";
    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Tahoma, sans-serif; max-width: 560px; margin: 0 auto; border: 1px solid #e2e8f0; border-radius: 12px; overflow: hidden;">
        <div style="background: #0f766e; color: #ffffff; padding: 16px 20px; font-size: 16px; font-weight: 700;">
          ${escapeHtml(title)}
        </div>
        <div style="padding: 20px; color: #1e293b; font-size: 14px; line-height: 1.65; white-space: pre-wrap;">${escapeHtml(body)}</div>
        ${
          actionUrl
            ? `<div style="padding: 0 20px 20px;"><a href="${escapeHtml(actionUrl)}" style="display: inline-block; background: #0f766e; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-weight: 600; font-size: 14px;">เปิดดูรายการ</a></div>`
            : ""
        }
      </div>`;
    try {
      if (secret.startsWith("smtp://") || secret.startsWith("smtps://")) {
        await sendSmtpEmail(secret, emailFrom === "onboarding@resend.dev" ? "" : emailFrom, validEmails, title, html);
      } else {
        await sendResendEmail(secret, emailFrom, validEmails, title, html, `${title}\n\n${body}${actionUrl ? "\n\n" + actionUrl : ""}`);
      }
      sent = validEmails.length;
    } catch (e) {
      failed = validEmails.length;
      errors.push((e as Error).message);
    }
  }

  return { ok: failed === 0 && sent > 0, channel: input.channel, sent, failed, errors };
}
