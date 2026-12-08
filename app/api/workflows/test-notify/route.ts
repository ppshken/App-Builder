import { AuthError } from "@/lib/auth-error";
import { authFailure, authJsonResponse } from "@/lib/auth-http-response";
import { assertSameOrigin, cookieToken } from "@/lib/auth-request";
import { parseNotifyTargets, sendChannelNotification } from "@/lib/notification-channels";
import { dispatchInAppNotification } from "@/lib/in-app-notifications";
import { protectedRequestIdentityOptions } from "@/lib/request-identity";
import { SystemRequestIdentity } from "@/lib/system-request-identity";
import { getSystemRuntime } from "@/lib/system-runtime";
import { NOTIFY_CHANNELS, type NotifyChannel } from "@/lib/workflow-config";

export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    assertSameOrigin(request);
    const token = cookieToken(request.headers.get("cookie"));
    if (!token) throw new AuthError("กรุณาเข้าสู่ระบบก่อนใช้งาน", 401);
    const runtime = await getSystemRuntime();
    const identity = new SystemRequestIdentity(runtime.database);
    const url = new URL(request.url);
    const resolved = await runtime.database.transaction((session) =>
      identity.resolveInSession(session, token, protectedRequestIdentityOptions(request, url))
    );
    if (!resolved.user) throw new AuthError("กรุณาเข้าสู่ระบบก่อนใช้งาน", 401);
    if (!resolved.access.builder && !resolved.access.owner) {
      throw new AuthError("เฉพาะผู้พัฒนาแอปเท่านั้นที่ทดสอบส่งแจ้งเตือนได้", 403);
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const channel = String(body.channel || "");
    if (!Object.hasOwn(NOTIFY_CHANNELS, channel)) {
      throw new AuthError("กรุณาเลือกช่องทาง กระดิ่งในแอป, LINE, Telegram หรือ Email", 400);
    }
    const title = typeof body.title === "string" && body.title.trim() ? body.title.trim() : "ทดสอบแจ้งเตือนจาก App-Builder";
    const message =
      typeof body.body === "string" && body.body.trim()
        ? body.body.trim()
        : `ทดสอบการเชื่อมต่อช่องทาง ${channel.toUpperCase()} สำเร็จจากแอป ${resolved.application?.id || "default"}`;
    const viewName = typeof body.view_name === "string" ? body.view_name.trim() : "";

    if (channel === "in_app") {
      const targets = parseNotifyTargets(body.target);
      const res = await dispatchInAppNotification({
        appId: resolved.application?.id || "default",
        targets,
        title,
        body: message,
        viewName,
        fallbackUserId: resolved.user.id,
      });
      if (!res.ok) {
        throw new AuthError(`ส่งทดสอบเข้ากระดิ่งไม่สำเร็จ: ${res.errors[0] || "ตรวจสอบผู้รับ"}`, 400);
      }
      return authJsonResponse(request, {
        ok: true,
        sent: res.sent,
        message: `ส่งแจ้งเตือนทดสอบเข้ากระดิ่งแล้ว (${res.sent} บัญชี)`,
      });
    }

    const secretKey = typeof body.secret_key === "string" ? body.secret_key.trim() : "";
    if (!secretKey || !/^[A-Z][A-Z0-9_]{1,63}$/.test(secretKey)) {
      throw new AuthError("ชื่อค่าลับไม่ถูกต้อง (ต้องเป็นตัวพิมพ์ใหญ่ เช่น LINE_CHANNEL_TOKEN)", 400);
    }
    const targets = parseNotifyTargets(body.target);
    if (!targets.length) {
      throw new AuthError("กรุณาระบุผู้รับทดสอบ (User/Group ID, Chat ID หรือ Email)", 400);
    }
    const origin = (process.env.NEXT_PUBLIC_APP_URL || process.env.APP_BASE_URL || url.origin).replace(/\/$/, "");
    const actionUrl = viewName
      ? `${origin}/app/${encodeURIComponent(resolved.application?.id || "default")}/?view=${encodeURIComponent(viewName)}`
      : "";

    const result = await sendChannelNotification({
      channel: channel as NotifyChannel,
      secretKey,
      targets,
      title,
      body: message,
      actionUrl,
      lineFlex: body.line_flex === true,
    });

    if (!result.ok) {
      throw new AuthError(`ส่งทดสอบไม่สำเร็จ: ${result.errors[0] || "ตรวจสอบ Token และผู้รับ"}`, 502);
    }
    return authJsonResponse(
      request,
      { ok: true, message: `ส่งทดสอบ ${channel.toUpperCase()} สำเร็จ (${result.sent} ปลายทาง)`, ...result },
      token,
      200
    );
  } catch (error) {
    return authFailure(error);
  }
}
