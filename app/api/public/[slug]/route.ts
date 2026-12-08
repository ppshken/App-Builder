import { NextResponse } from "next/server";
import type { Column } from "@/lib/columns";
import {
  ensurePublicFormTables,
  generateTrackingCode,
  hydratePublicForm,
  normalizePublicColumnValue,
  PUBLIC_SUPPORTED_TYPES,
  withPublicFormsPg,
} from "@/lib/public-forms";

export const dynamic = "force-dynamic";

// Simple bounded in-memory rate limiter (20 submissions / 10 min per IP)
const rateBucket = new Map<string, number[]>();
function checkRateLimit(ip: string): boolean {
  const now = Date.now();
  const windowMs = 10 * 60_000;
  const list = (rateBucket.get(ip) || []).filter((t) => now - t < windowMs);
  if (list.length >= 20) return false;
  list.push(now);
  rateBucket.set(ip, list);
  if (rateBucket.size > 2000) {
    const firstKey = rateBucket.keys().next().value;
    if (firstKey) rateBucket.delete(firstKey);
  }
  return true;
}

function clientIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 64);
  return request.headers.get("x-real-ip") || "local";
}

function hydrateSimpleCol(r: Record<string, unknown>): Column {
  return {
    name: String(r.name),
    label: String(r.label || r.name),
    type: String(r.type || "text") as Column["type"],
    required: Number(r.required) === 1,
    options: String(r.options || ""),
    is_virtual: Number(r.is_virtual) === 1,
    max_length: r.max_length != null ? Number(r.max_length) : undefined,
  };
}

export async function GET(request: Request, ctx: { params: Promise<{ slug: string }> }) {
  try {
    const { slug } = await ctx.params;
    if (!slug || !/^[a-zA-Z0-9_-]{4,64}$/.test(slug)) {
      return NextResponse.json({ error: "ลิงก์ฟอร์มไม่ถูกต้อง" }, { status: 400 });
    }
    const track = new URL(request.url).searchParams.get("track")?.trim().toUpperCase() || "";

    const data = await withPublicFormsPg(async (client) => {
      await ensurePublicFormTables(client);
      const formRow = (await client.query(`SELECT * FROM _public_forms WHERE slug = $1 LIMIT 1`, [slug])).rows[0];
      if (!formRow) return null;
      const form = hydratePublicForm(formRow);
      const colRows = (
        await client.query(`SELECT * FROM _columns WHERE table_name = $1 ORDER BY pos, id`, [form.table_name])
      ).rows.map(hydrateSimpleCol);
      const colMap = new Map(colRows.map((c) => [c.name, c]));

      if (track) {
        if (!form.tracking_enabled) {
          return { error: "ฟอร์มนี้ไม่ได้เปิดระบบติดตามสถานะ", status: 403 };
        }
        const subRow = (
          await client.query(
            `SELECT * FROM _public_form_submissions WHERE form_id = $1 AND tracking_code = $2 LIMIT 1`,
            [form.id, track]
          )
        ).rows[0];
        if (!subRow) {
          return { error: "ไม่พบรหัสติดตามสถานะนี้ กรุณาตรวจสอบอีกครั้ง", status: 404 };
        }
        const allowedTrackCols = (form.tracking_columns.length ? form.tracking_columns : form.visible_columns).filter((c) =>
          colMap.has(c) && !colMap.get(c)!.is_virtual
        );
        const selectSql = ["id", ...allowedTrackCols].map((c) => `"${c}"`).join(", ");
        const rowRes = await client.query(`SELECT ${selectSql} FROM "t_${form.table_name}" WHERE id = $1 LIMIT 1`, [
          subRow.row_id,
        ]);
        const record = rowRes.rows[0];
        if (!record) {
          return { error: "รายการนี้ถูกลบออกจากระบบแล้ว", status: 404 };
        }
        return {
          tracking: {
            tracking_code: track,
            submitted_at: Number(subRow.created_at),
            fields: allowedTrackCols.map((name) => ({
              name,
              label: colMap.get(name)?.label || name,
              type: colMap.get(name)?.type || "text",
              value: record[name] ?? null,
            })),
          },
        };
      }

      const now = Date.now();
      const expired = form.expires_at !== null && now > form.expires_at;
      const limitReached = form.max_submissions !== null && form.submission_count >= form.max_submissions;
      const columns = form.visible_columns
        .map((name) => colMap.get(name))
        .filter((c): c is Column => !!c && !c.is_virtual && PUBLIC_SUPPORTED_TYPES.has(c.type))
        .map((c) => ({
          name: c.name,
          label: c.label,
          type: c.type,
          required: !!c.required,
          options: c.options || "",
          max_length: c.max_length || null,
        }));

      return {
        form: {
          slug: form.slug,
          title: form.title,
          description: form.description,
          success_message: form.success_message,
          tracking_enabled: form.tracking_enabled,
          active: form.active,
          expired,
          limit_reached: limitReached,
          columns,
        },
      };
    });

    if (!data) return NextResponse.json({ error: "ไม่พบฟอร์มสาธารณะนี้" }, { status: 404 });
    if ("error" in data && data.error) return NextResponse.json({ error: data.error }, { status: data.status || 400 });
    return NextResponse.json(data, { status: 200 });
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message || "โหลดฟอร์มไม่สำเร็จ" }, { status: 500 });
  }
}

export async function POST(request: Request, ctx: { params: Promise<{ slug: string }> }) {
  try {
    const { slug } = await ctx.params;
    if (!slug || !/^[a-zA-Z0-9_-]{4,64}$/.test(slug)) {
      return NextResponse.json({ error: "ลิงก์ฟอร์มไม่ถูกต้อง" }, { status: 400 });
    }
    if (!checkRateLimit(clientIp(request))) {
      return NextResponse.json({ error: "ส่งข้อมูลถี่เกินไป กรุณารอสักครู่แล้วลองใหม่" }, { status: 429 });
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const values = (body.values && typeof body.values === "object" && !Array.isArray(body.values)
      ? body.values
      : body) as Record<string, unknown>;

    const result = await withPublicFormsPg(async (client) => {
      await ensurePublicFormTables(client);
      await client.query("BEGIN");
      try {
        const formRow = (
          await client.query(`SELECT * FROM _public_forms WHERE slug = $1 LIMIT 1 FOR UPDATE`, [slug])
        ).rows[0];
        if (!formRow) throw Object.assign(new Error("ไม่พบฟอร์มสาธารณะนี้"), { status: 404 });
        const form = hydratePublicForm(formRow);
        if (!form.active) throw Object.assign(new Error("ฟอร์มนี้ปิดรับข้อมูลแล้ว"), { status: 403 });
        if (form.expires_at !== null && Date.now() > form.expires_at) {
          throw Object.assign(new Error("ฟอร์มนี้หมดเวลารับข้อมูลแล้ว"), { status: 403 });
        }
        if (form.max_submissions !== null && form.submission_count >= form.max_submissions) {
          throw Object.assign(new Error("ฟอร์มนี้รับข้อมูลครบตามจำนวนที่กำหนดแล้ว"), { status: 403 });
        }

        const colRows = (
          await client.query(`SELECT * FROM _columns WHERE table_name = $1 ORDER BY pos, id`, [form.table_name])
        ).rows.map(hydrateSimpleCol);
        const colMap = new Map(colRows.map((c) => [c.name, c]));

        const insertCols: string[] = [];
        const insertVals: unknown[] = [];
        const insertedSet = new Set<string>();

        for (const colName of form.visible_columns) {
          const col = colMap.get(colName);
          if (!col || col.is_virtual || !PUBLIC_SUPPORTED_TYPES.has(col.type)) continue;
          const raw = values[colName];
          const val = normalizePublicColumnValue(col, raw);
          if (col.required && (val === null || val === undefined || val === "" || val === "[]")) {
            throw Object.assign(new Error(`กรุณากรอกข้อมูลในช่อง "${col.label}"`), { status: 400 });
          }
          insertCols.push(colName);
          insertVals.push(val);
          insertedSet.add(colName);
        }

        // Apply server-side fixed values (cannot be spoofed by external client)
        for (const [k, v] of Object.entries(form.fixed_values)) {
          const col = colMap.get(k);
          if (!col || col.is_virtual) continue;
          const val = normalizePublicColumnValue(col, v);
          if (insertedSet.has(k)) {
            const idx = insertCols.indexOf(k);
            insertVals[idx] = val;
          } else {
            insertCols.push(k);
            insertVals.push(val);
            insertedSet.add(k);
          }
        }

        if (!insertCols.length) {
          throw Object.assign(new Error("ไม่มีข้อมูลที่บันทึกได้"), { status: 400 });
        }

        const colSql = insertCols.map((c) => `"${c}"`).join(", ");
        const phSql = insertCols.map((_, i) => `$${i + 1}`).join(", ");
        const ins = await client.query(
          `INSERT INTO "t_${form.table_name}" (${colSql}) VALUES (${phSql}) RETURNING id`,
          insertVals
        );
        const rowId = Number(ins.rows[0].id);
        const trackingCode = generateTrackingCode();
        const now = Date.now();

        await client.query(
          `INSERT INTO _public_form_submissions (tracking_code, form_id, app_id, table_name, row_id, created_at)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [trackingCode, form.id, form.app_id, form.table_name, rowId, now]
        );
        await client.query(`UPDATE _public_forms SET submission_count = submission_count + 1 WHERE id = $1`, [form.id]);
        await client.query("COMMIT");

        return {
          ok: true,
          row_id: rowId,
          tracking_code: form.tracking_enabled ? trackingCode : null,
          message: form.success_message,
        };
      } catch (err) {
        await client.query("ROLLBACK").catch(() => {});
        throw err;
      }
    });

    return NextResponse.json(result, { status: 201 });
  } catch (error) {
    const status = Number((error as { status?: number }).status) || 500;
    return NextResponse.json({ error: (error as Error).message || "บันทึกข้อมูลไม่สำเร็จ" }, { status });
  }
}
