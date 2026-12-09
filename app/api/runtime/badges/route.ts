import { NextResponse } from "next/server";
import { authFailure } from "@/lib/auth-http-response";
import { cookieToken } from "@/lib/auth-request";
import type { AppSettings } from "@/lib/app-settings";
import type { AppView } from "@/lib/views";
import { countUnreadInAppNotifications } from "@/lib/in-app-notifications";
import { protectedRequestIdentityOptions } from "@/lib/request-identity";
import { SystemRequestIdentity } from "@/lib/system-request-identity";
import { getSystemRuntime } from "@/lib/system-runtime";
import { hashCacheToken, serverCache } from "@/lib/server-cache";

export const dynamic = "force-dynamic";

function cloneHeaders(request: Request): Headers {
  const h = new Headers();
  for (const key of ["cookie", "host", "origin", "x-nocode-app", "x-nocode-route-app", "x-nocode-workspace"]) {
    const val = request.headers.get(key);
    if (val) h.set(key, val);
  }
  return h;
}

export async function GET(request: Request) {
  try {
    const token = cookieToken(request.headers.get("cookie"));
    if (!token) {
      return NextResponse.json({ views: {}, bell: null }, { status: 401 });
    }
    const url = new URL(request.url);
    const appParam = url.searchParams.get("app") || "";
    const asParam = url.searchParams.get("as") || "";
    const badgeCacheKey = `${appParam || "default"}:${hashCacheToken(token)}:${asParam}`;
    const cachedBadge = serverCache.badges.get(badgeCacheKey);
    if (cachedBadge) {
      return NextResponse.json(cachedBadge, { headers: { "Cache-Control": "no-store" } });
    }
    const runtime = await getSystemRuntime();
    const headers = cloneHeaders(request);

    const qs = new URLSearchParams();
    if (appParam) qs.set("app", appParam);
    if (asParam) qs.set("as", asParam);
    const qsStr = qs.toString();

    const viewsUrl = `${url.origin}/api/views?runtime=1${qsStr ? "&" + qsStr : ""}`;
    const settingsUrl = `${url.origin}/api/settings${appParam ? "?app=" + encodeURIComponent(appParam) : ""}`;

    const [viewsResp, settingsResp, resolvedIdentity] = await Promise.all([
      runtime.builder.listViews(new Request(viewsUrl, { method: "GET", headers })),
      runtime.applications.settings(new Request(settingsUrl, { method: "GET", headers })),
      runtime.database
        .transaction((session) =>
          new SystemRequestIdentity(runtime.database).resolveInSession(
            session,
            token,
            protectedRequestIdentityOptions(request, url)
          )
        )
        .catch(() => null),
    ]);

    const currentAppId = resolvedIdentity?.application?.id || appParam || "default";
    const inAppUnread =
      resolvedIdentity?.user?.id
        ? await countUnreadInAppNotifications(currentAppId, resolvedIdentity.user.id)
        : 0;

    if (!viewsResp.ok) {
      return NextResponse.json({ views: {}, bell: null }, { headers: { "Cache-Control": "no-store" } });
    }

    const viewsPayload = (await viewsResp.json().catch(() => ({ views: [] }))) as { views?: AppView[] };
    const views: AppView[] = Array.isArray(viewsPayload.views) ? viewsPayload.views : [];
    const settings = settingsResp.ok ? ((await settingsResp.json().catch(() => null)) as AppSettings | null) : null;

    // Collect unique (table, slice) queries
    type QuerySpec = { table: string; slice: string };
    const uniqueQueries = new Map<string, QuerySpec>();
    const viewBindings: Array<{ viewName: string; key: string }> = [];
    let bellKey: string | null = null;

    for (const v of views) {
      if (!v.table_name) continue;
      const mode = v.display?.badge_mode || "none";
      if (mode === "none") continue;
      const slice = mode === "slice" ? (v.display?.badge_slice || v.slice_name || "") : (v.slice_name || "");
      const key = `${v.table_name}::${slice}`;
      if (!uniqueQueries.has(key)) uniqueQueries.set(key, { table: v.table_name, slice });
      viewBindings.push({ viewName: v.name, key });
    }

    const hdr = settings?.header;
    if (hdr?.show_notifications && hdr.notifications_badge !== false && hdr.notifications_view) {
      const notifView = views.find((v) => v.name === hdr.notifications_view);
      if (notifView?.table_name) {
        const slice = hdr.notifications_badge_slice || notifView.slice_name || "";
        const key = `${notifView.table_name}::${slice}`;
        if (!uniqueQueries.has(key)) uniqueQueries.set(key, { table: notifView.table_name, slice });
        bellKey = key;
      }
    }

    if (uniqueQueries.size === 0) {
      return NextResponse.json(
        { views: {}, bell: inAppUnread > 0 ? inAppUnread : null, in_app_unread: inAppUnread },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    // Cap at 25 distinct badge queries for safety
    const entries = Array.from(uniqueQueries.entries()).slice(0, 25);
    const counts = new Map<string, number>();

    await Promise.all(
      entries.map(async ([key, spec]) => {
        try {
          const p = new URLSearchParams({ page: "1", page_size: "1" });
          if (spec.slice) p.set("slice", spec.slice);
          if (appParam) p.set("app", appParam);
          if (asParam) p.set("as", asParam);
          const dataReq = new Request(`${url.origin}/api/data/${encodeURIComponent(spec.table)}?${p.toString()}`, {
            method: "GET",
            headers,
          });
          const dataResp = await runtime.legacyData.getData(dataReq, spec.table);
          if (!dataResp.ok) return;
          const j = (await dataResp.json().catch(() => ({}))) as { total?: number; rows?: unknown[] };
          const total = typeof j.total === "number" ? j.total : Array.isArray(j.rows) ? j.rows.length : 0;
          counts.set(key, total);
        } catch {
          // Ignore individual badge errors so one broken slice never breaks all badges
        }
      })
    );

    const viewCounts: Record<string, number> = {};
    for (const b of viewBindings) {
      const val = counts.get(b.key);
      if (val !== undefined) viewCounts[b.viewName] = val;
    }

    const viewBell = bellKey && counts.has(bellKey) ? (counts.get(bellKey) ?? 0) : null;
    const bell =
      viewBell !== null || inAppUnread > 0
        ? (viewBell ?? 0) + inAppUnread
        : null;

    const payload = { views: viewCounts, bell, in_app_unread: inAppUnread };
    serverCache.badges.set(badgeCacheKey, payload, 30_000);
    return NextResponse.json(
      payload,
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (e) {
    return authFailure(e);
  }
}
