"use client";

import Link from "next/link";
import { useState } from "react";
import type { Column } from "@/lib/columns";
import { NOTIFY_CHANNELS, type NotifyChannel, type WorkflowStep } from "@/lib/workflow-config";
import Formula from "./WorkflowFormula";
import SearchSelect from "./SearchSelect";
import "./feature-panels.css";

type NotifyStep = Extract<WorkflowStep, { kind: "notify" }>;

const DEFAULT_SECRET_BY_CHANNEL: Record<NotifyChannel, string> = {
  in_app: "",
  line: "LINE_CHANNEL_TOKEN",
  telegram: "TELEGRAM_BOT_TOKEN",
  email: "RESEND_API_KEY",
};

const CHANNEL_SUB: Record<NotifyChannel, string> = {
  in_app: "กระดิ่งในแอป (ไม่ต้องใช้ Token)",
  line: "ข้อความ / Flex Card",
  telegram: "Bot แชท / กลุ่ม",
  email: "Resend / SMTP",
};

const TARGET_HINT: Record<NotifyChannel, string> = {
  in_app: 'ใส่ "*" (ทุกคนในแอป), "dept:ชื่อแผนก" (ทั้งแผนก), หรืออีเมล/ชื่อผู้ใช้ เช่น "somchai@co.th" หรือ [assigned_email]',
  line: 'ใส่ LINE User ID (U...) หรือ Group ID (C...) เช่น "C1234567890" หรืออ้างคอลัมน์ [line_group_id]',
  telegram: 'ใส่ Telegram Chat ID เช่น "-1001234567890" (หลายคนคั่นด้วยจุลภาคหรือ LIST(...))',
  email: 'ใส่อีเมลผู้รับ เช่น "manager@company.com" หรือ [email] (หลายคนคั่นด้วยจุลภาคหรือ LIST(...))',
};

const SECRET_HINT: Record<NotifyChannel, string> = {
  in_app: "ส่งเข้ากระดิ่งในแอปโดยตรง ไม่ต้องตั้งค่าลับ",
  line: "เก็บ Channel Access Token จาก LINE Developers ในคลังค่าลับชื่อ LINE_CHANNEL_TOKEN",
  telegram: "เก็บ Bot Token จาก @BotFather ในคลังค่าลับชื่อ TELEGRAM_BOT_TOKEN",
  email: "เก็บ Resend API Key (re_...) หรือ SMTP URL (smtps://user:pass@host:465) ในคลังค่าลับ",
};

export default function NotifyStepEditor({
  step,
  index,
  cols,
  tables,
  views,
  tableName,
  onChange,
}: {
  step: NotifyStep;
  index: number;
  cols: Column[];
  tables: { name: string; label: string; columns: Column[] }[];
  views: { name: string; label: string; table_name: string; kind: string; position: string }[];
  tableName: string;
  onChange: (next: NotifyStep) => void;
}) {
  const [testTarget, setTestTarget] = useState("");
  const [testBusy, setTestBusy] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const handleChannelChange = (channel: NotifyChannel) => {
    const isDefaultKey = Object.values(DEFAULT_SECRET_BY_CHANNEL).includes(step.secret_key) || !step.secret_key;
    onChange({
      ...step,
      channel,
      secret_key: isDefaultKey ? DEFAULT_SECRET_BY_CHANNEL[channel] : step.secret_key,
      line_flex: channel === "line" ? (step.line_flex ?? true) : false,
    });
    setTestMsg(null);
  };

  async function runTestSend() {
    setTestBusy(true);
    setTestMsg(null);
    try {
      const res = await fetch("/api/workflows/test-notify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: step.channel,
          secret_key: step.secret_key,
          target: testTarget.trim(),
          title: "ทดสอบแจ้งเตือนจาก App-Builder",
          body: `ทดสอบส่งแจ้งเตือนช่องทาง ${NOTIFY_CHANNELS[step.channel]} สำเร็จแล้ว`,
          view_name: step.view_name,
          line_flex: step.line_flex,
        }),
      });
      const data = await res.json().catch(() => ({}));
      setTestMsg(
        res.ok
          ? { ok: true, text: data.message || "ส่งทดสอบสำเร็จ" }
          : { ok: false, text: data.error || "ส่งทดสอบไม่สำเร็จ" }
      );
    } catch (e) {
      setTestMsg({ ok: false, text: (e as Error).message });
    } finally {
      setTestBusy(false);
    }
  }

  return (
    <div style={{ display: "grid", gap: 14 }}>
      <div className="fp-form-group">
        <div className="fp-form-group-title">
          <span className="fp-step-badge">1</span>
          <span>เลือกช่องทางและค่าลับ (Token)</span>
        </div>
        <div className="fp-channel-grid" role="group" aria-label="ช่องทางแจ้งเตือน">
          {(Object.entries(NOTIFY_CHANNELS) as [NotifyChannel, string][]).map(([ch, label]) => (
            <button
              key={ch}
              type="button"
              className="fp-channel-btn"
              aria-pressed={step.channel === ch}
              onClick={() => handleChannelChange(ch)}
            >
              <strong>{label.split(" ")[0]}</strong>
              <small>{CHANNEL_SUB[ch]}</small>
            </button>
          ))}
        </div>

        {step.channel !== "in_app" ? (
          <div className="field">
            <label htmlFor={`step-notify-secret-${index}`}>ชื่อค่าลับ (Secret Key)</label>
            <input
              id={`step-notify-secret-${index}`}
              value={step.secret_key}
              placeholder={DEFAULT_SECRET_BY_CHANNEL[step.channel]}
              onChange={(e) => onChange({ ...step, secret_key: e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, "") })}
            />
            <small className="hint">
              {SECRET_HINT[step.channel]} ·{" "}
              <Link href="/apps?tab=central" target="_blank">
                เปิดคลังค่าลับ ↗
              </Link>
            </small>
          </div>
        ) : (
          <small className="hint">ส่งตรงเข้ากระดิ่งแจ้งเตือนในแอป ไม่ต้องใช้ Token · แนบลิงก์เปิดแถวต้นทางให้อัตโนมัติ</small>
        )}
      </div>

      <div className="fp-form-group">
        <div className="fp-form-group-title">
          <span className="fp-step-badge">2</span>
          <span>ผู้รับและเนื้อหาแจ้งเตือน</span>
        </div>

        <Formula
          label="ผู้รับแจ้งเตือน (Target ID / Chat ID / Email)"
          columns={cols}
          tables={tables}
          value={step.target_expr}
          onChange={(target_expr) => onChange({ ...step, target_expr })}
        />
        <small className="hint" style={{ marginTop: -6 }}>
          {TARGET_HINT[step.channel]}
        </small>

        <Formula
          label="หัวข้อแจ้งเตือน (Title / Subject)"
          columns={cols}
          tables={tables}
          value={step.title_expr}
          onChange={(title_expr) => onChange({ ...step, title_expr })}
        />

        <Formula
          label="ข้อความแจ้งเตือน (Body)"
          columns={cols}
          tables={tables}
          value={step.body_expr}
          onChange={(body_expr) => onChange({ ...step, body_expr })}
        />
      </div>

      <div className="fp-form-group">
        <div className="fp-form-group-title">
          <span className="fp-step-badge">3</span>
          <span>ลิงก์เปิดรายการและรูปแบบ</span>
        </div>
        <div className="field">
          <label htmlFor={`step-notify-view-${index}`}>แนบปุ่มลิงก์เปิดหน้ารายการ (ไม่บังคับ)</label>
          <SearchSelect
            id={`step-notify-view-${index}`}
            value={step.view_name}
            onChange={(e) => onChange({ ...step, view_name: e.target.value })}
          >
            <option value="">ไม่แนบปุ่มลิงก์</option>
            {views
              .filter((v) => v.table_name === tableName && v.position !== "inline" && v.kind !== "form")
              .map((v) => (
                <option key={v.name} value={v.name}>
                  {v.label}
                </option>
              ))}
          </SearchSelect>
        </div>

        {step.channel === "line" && (
          <label className={`fp-chip-check ${step.line_flex !== false ? "is-checked" : ""}`}>
            <input
              type="checkbox"
              checked={step.line_flex !== false}
              onChange={(e) => onChange({ ...step, line_flex: e.target.checked })}
            />
            <span>ส่งแบบการ์ดสวยงาม (LINE Flex Message)</span>
          </label>
        )}
      </div>

      <details className="fp-logs">
        <summary>ทดสอบส่งแจ้งเตือนทันที (Test Send)</summary>
        <div style={{ display: "grid", gap: 10, marginTop: 10 }}>
          <div className="field">
            <label htmlFor={`step-notify-test-${index}`}>ผู้รับทดสอบ (ใส่ค่าจริงไม่ต้องมีเครื่องหมายคำพูด)</label>
            <input
              id={`step-notify-test-${index}`}
              value={testTarget}
              placeholder={
                step.channel === "line"
                  ? "U1234567890abcdef..."
                  : step.channel === "telegram"
                  ? "-1001234567890"
                  : "you@company.com"
              }
              onChange={(e) => setTestTarget(e.target.value)}
            />
          </div>
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={testBusy || !testTarget.trim() || !step.secret_key.trim()}
              onClick={() => void runTestSend()}
            >
              {testBusy ? "กำลังส่งทดสอบ…" : `ส่งทดสอบทาง ${step.channel.toUpperCase()}`}
            </button>
          </div>
          {testMsg && (
            <p className={testMsg.ok ? "success-banner" : "error-banner"} role="status">
              {testMsg.text}
            </p>
          )}
        </div>
      </details>
    </div>
  );
}
