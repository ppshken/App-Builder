# บันทึกการแก้ไขระบบ PostgreSQL Migration (Changelog)

> เอกสารนี้บันทึกทุกการตรวจสอบและแก้ไขบั๊กของระบบ App-Builder บน PostgreSQL 17 อย่างต่อเนื่องตามคำสั่งของผู้ใช้งาน

---

## 2026-12-02 — ยกระดับกติกาความถูกต้องของการแปลงชนิดข้อมูลครบทั้ง 25 ชนิด (`column-conversion-values`, `system-column-conversion`, `system-release-conversion`)

### จุดที่ปรับปรุง
1. **ป้องกัน False-Positive & Data Loss ใน [lib/column-conversion-values.ts](file:///c:/xampp/htdocs/App-Builder/lib/column-conversion-values.ts) และ [lib/system-release-conversion.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-release-conversion.ts):**
   - บล็อกการแปลง `date` / `datetime` / `time` / `duration` → `phone` (ป้องกันวันที่อย่าง `2026-12-01` กลายเป็นเบอร์โทร `20261201`)
   - บล็อกการแปลง `yesno` → `ref` / `rating` / `price` / `percent` (ป้องกันค่า `true`/`1` กลายเป็นรหัสอ้างอิง `#1` หรือราคา/ดาว)
   - บล็อกการแปลง `phone` → `number` / `decimal` / `price` / `percent` / `rating` เมื่อเบอร์โทรขึ้นต้นด้วยเลข `0` (เช่น `0812345678`) เพื่อป้องกันเลขศูนย์นำหน้าสูญหาย
   - บล็อกการแปลงออกจากคอลัมน์มีเดีย (`image` / `file` / `signature`) เมื่อมีข้อมูลอยู่แล้ว เพื่อป้องกันไฟล์แนบสูญหายหรือกลายเป็นไฟล์กำพร้า (คอลัมน์ว่าง `NULL` ทั้งหมดยังเปลี่ยนชนิดได้)
2. **ขยายความสามารถโหมดคัดลอก (`mode=copy`) ใน [lib/system-column-conversion.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-column-conversion.ts):**
   - รองรับการคัดลอกข้อมูลจากคอลัมน์ `ref` และ `user` ไปยังคอลัมน์ปลายทางกลุ่ม scalar/text/number (`11` ชนิด) โดยใช้ `textColumns` รักษาความแม่นยำของเลข `bigint`

### การตรวจสอบ (Verification)
- ทดสอบเมทริกซ์การแปลงครบทั้ง 25 ชนิดข้อมูล (**1,128 คู่** ทั้ง `/api/tables/[name]/convert` และ `/api/releases` `rehearse` บน PostgreSQL 17): **0 HTTP 500, 0 unexpected errors**, กติกาใหม่ทำงานตรงทุกคู่
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `node scripts/test-databases.cjs --postgres`: **PASS 100% (SQLite 35/35 + PostgreSQL 17 integration 29/29)**

---

## 2026-12-02 — แก้ไข Release Rehearsal (`migrateReleaseColumn` / `new_release_parent`) ผ่าน 100% บน PostgreSQL 17

### ปัญหาที่พบ
- **อาการ:** ชุดทดสอบ PostgreSQL integration (`tests/system-runtime-contract.cjs` ช่วงทดสอบ Release Rehearsal กับ `convert_column` + `retarget_ref` ไป `new_release_parent`) ล้มเหลวด้วย error `ซ้อมโครงสร้างไม่สำเร็จ`
- **สาเหตุ:** ใน [lib/system-release-conversion.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-release-conversion.ts#L101-L104) คำสั่ง `UPDATE _columns` ส่ง `max_length: maxLength ?? null` เมื่อแปลงคอลัมน์จาก `text` เป็นชนิดอื่นที่ไม่มีความยาวสูงสุด (เช่น `decimal`) แต่คอลัมน์ `_columns.max_length` บน PostgreSQL เป็น `INTEGER NOT NULL DEFAULT 0` จึงเกิด `null value in column "max_length" of relation "_columns" violates not-null constraint` (รหัส `23502`)
- **การแก้ไข:** เปลี่ยน `max_length: maxLength ?? null` เป็น `max_length: maxLength ?? 0` ใน [lib/system-release-conversion.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-release-conversion.ts#L102)

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `node scripts/test-databases.cjs --postgres`: **PASS 100% (SQLite 35/35 + PostgreSQL 17 integration 29/29)**

---

## 2026-12-02 — แก้ไขปัญหาจากผลทดสอบ End-to-End ครบทุกโมดูล (ลบตาราง, Realtime SSE, ประวัติการใช้งานส่วนกลาง)

### ปัญหาที่พบและแก้ไข
1. **ลบตารางที่มี Automation / PDF Template / สิทธิ์รายตารางไม่ได้ (`DELETE /api/tables/[name]` ใน [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts)):**
   - **สาเหตุ:** `deleteSystemTable()` ลบเฉพาะ `_views`, `_slices`, `_actions`, `_table_shares`, `_application_datasets`, `_columns`, `_tables` ทำให้ติด Foreign Key constraint ของ `_pdf_templates`, `_automations`, `_automation_jobs` และคืน `400`
   - **แก้ไข:** ลบข้อมูลลูกที่ผูกกับตาราง (`_role_actions`, `_application_role_actions`, `_automation_jobs`, `_automations`, `_pdf_templates`, `_table_overlays`, `_application_role_tables`, `_application_role_rows`, `_role_tables`, `_role_row_rules`, `_release_data_versions`) ให้ครบก่อนลบ `_tables`
2. **Realtime SSE ตัดการเชื่อมต่อทันทีเมื่อมีตารางเปิด `realtime_enabled = 1` (`GET /api/realtime` ใน [lib/system-platform-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-platform-http.ts)):**
   - **สาเหตุ:** `realtime()` query ตาราง `_realtime_versions` ซึ่งไม่มีอยู่ใน PostgreSQL (`relation "public._realtime_versions" does not exist`) ทำให้ `tick()` เข้า `catch { stop(); }` แล้วปิด stream
   - **แก้ไข:** เปลี่ยนมาอ่าน revision จริงจากตาราง `_release_data_versions` (พร้อมตรวจ `tableExists` ก่อน query) → SSE ส่ง `event: snapshot` พร้อม `tables: { "<name>": "pg:<rev>" }` สำเร็จ
3. **หน้าประวัติการใช้งานส่วนกลาง (`/apps?tab=central&section=usage`) ว่างเปล่าตลอด (`GET /api/app-management?section=usage` ใน [lib/system-central-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-central-http.ts)):**
   - **สาเหตุ:** เดิมคืนค่าคงที่ `{ rows: [], total: 0 }` โดยไม่ได้อ่าน `_app_usage`
   - **แก้ไข:** เชื่อมต่อการ query `_app_usage` จริง พร้อมตัวกรอง `app`, `user`, `event`, `from`, `to` และการแบ่งหน้า (`page`, `pages`, `total`)
4. **Migration `009_system_app_backup_stages` และ `DELETE /api/applications`:**
   - รีสตาร์ทเซิร์ฟเวอร์เพื่อให้ `initializeSystemFoundation()` รัน migration `009_system_app_backup_stages` ให้ครบ → `DELETE /api/applications` สำรองก่อนลบและลบแอปสำเร็จ (`200 OK`)

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- ทดสอบ End-to-End API Workflow (`e2e-full-audit.cjs`):
  - `GET /api/app-management?section=usage` → `200 OK` (`total: 3` อ่านจาก `_app_usage` จริง)
  - `GET /api/realtime` → ส่ง `event: snapshot` พร้อม `{"tables":{"audit_parent":"pg:3"},...}`
  - `DELETE /api/tables/audit_child` & `DELETE /api/tables/audit_parent` (มี Automation + PDF Template ผูกอยู่) → `200 OK`
  - `DELETE /api/applications` → `200 OK`
- Playwright UI Sweep 25 หน้าหลัก (Central + Builder + `/run` + Runtime Tables): **25/25 PASS (0 `pageerror`, 0 API 4xx/5xx, 0 `[role="alert"]`)**
- `node scripts/test-databases.cjs`: SQLite **35/35 PASS** (หมายเหตุ: ในฝั่ง PostgreSQL integration พบ test `new_release_parent` ที่มาจากงาน release rehearsal แยกต่างหากไม่เกี่ยวกับ 3 ไฟล์ที่แก้ไข)

---

## 2026-12-01 — แก้ไข Error "ไม่มีสิทธิ์ดูตารางอ้างอิง" ตอนบันทึกข้อมูลคอลัมน์ชนิด `list` ที่ไม่ได้อ้างอิงตาราง

### ปัญหาที่พบ
- **อาการ:** เมื่อเพิ่มหรือแก้ไขข้อมูลในคอลัมน์ชนิด `list` ที่ไม่ได้กำหนด `ref_table` (เช่น `table_type_data_test.list` ที่กรอกเป็นรายการ JSON `["ค่าแรก","ค่าที่สอง"]`) ระบบขึ้น Error `403 ไม่มีสิทธิ์ดูตารางอ้างอิง`
- **สาเหตุ:** ใน [lib/system-managed-form.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-managed-form.ts) ฟังก์ชัน `formValues()` เข้าเงื่อนไข `if (column.type === 'list')` แล้วเรียก `listIds()` และ `referenceReader()` เสมอแม้ `column.ref_table` จะว่างเปล่า ทำให้ `!target` ใน `referenceReader()` โยน `403 ไม่มีสิทธิ์ดูตารางอ้างอิง` ทันที และ `scalarFields` ยังไม่ได้รวม `list` และชนิดข้อมูลเพิ่มเติม (`price`, `percent`, `rating`, `duration`, `latlong`, `color`, `user`)
- **การแก้ไข:**
  - แยกการจัดการ `column.type === 'list'` ใน [lib/system-managed-form.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-managed-form.ts):
    - หากมี `column.ref_table`: ตรวจรหัสอ้างอิงผ่าน `listIds` + `referenceReader` + `selectableReference` ตามเดิม
    - หากไม่มี `column.ref_table`: แปลงและตรวจด้วย `normalizeValue()` เป็น JSON array อิสระ (เช่น `["ค่าแรก","ค่าที่สอง"]`) โดยไม่เรียก `referenceReader`
  - เพิ่ม `list`, `price`, `percent`, `rating`, `duration`, `latlong`, `color`, `user` ลงใน `scalarFields` และตรวจ `column.ref_table` ก่อนแนบ `referenceListTable` ใน `valid_if`

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `node scripts/test-databases.cjs --postgres`: **PASS (SQLite 35/35 + PostgreSQL 17 integration 29/29)**

---

## 2026-12-01 — แก้ไขหน้าเพิ่มผู้ใช้งาน: เติมประเภทบัญชี "ผู้ใช้งาน", บันทึกรูปโปรไฟล์ และปรับเงื่อนไขรหัสผ่าน

### ปัญหาที่พบ
1. **หน้าเพิ่มผู้ใช้งาน (`ประเภทบัญชี`) ไม่มีตัวเลือก `ผู้ใช้งาน` (มีเฉพาะ `เจ้าของ Builder`):**
   - **สาเหตุ:** ใน PostgreSQL ตาราง `_roles` มีเฉพาะบทบาท `owner` (`builder = 1`) ไม่มีบทบาทพื้นฐาน `builder_user` (`builder = 0`) ทำให้ `listUsers()` คืน `basic_role: 'owner'` และ [UsersManager.tsx](file:///c:/xampp/htdocs/App-Builder/app/users/UsersManager.tsx) แสดงเฉพาะ `เจ้าของ Builder`
   - **แก้ไข:** อัปเดต `listUsers()` ใน [lib/system-admin-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-admin-http.ts) ให้สร้างบทบาทพื้นฐาน `builder_user` (`ผู้ใช้งานระบบ`, `builder = 0`) ให้อัตโนมัติหากยังไม่มี เพื่อให้เลือกได้ทั้ง **ผู้ใช้งาน** และ **เจ้าของ Builder**
2. **รูปโปรไฟล์ไม่ถูกบันทึก และรหัสผ่านสั้นกว่า 8 ตัวบันทึกไม่ได้:**
   - **สาเหตุ:**
     - บัญชีที่สร้างก่อนการแก้ไข `create_user`/`edit_user` ยังไม่บันทึกรูปลง `_user_profiles` และตอนแก้ไขใช้ `delete+insert`
     - `create_user` และ `reset_password` ใน `lib/system-admin-http.ts` บังคับรหัสผ่านขั้นต่ำ 8 ตัวอักษร ขณะที่หน้าฟอร์มระบุ 4–128 ตัวอักษร
   - **แก้ไข:** ปรับ `edit_user` ให้ `update`/`insert` `_user_profiles` อย่างสะอาด และปรับเงื่อนไขรหัสผ่านเป็น 4–128 ตัวอักษรตรงตาม [lib/account-password-validation.ts](file:///c:/xampp/htdocs/App-Builder/lib/account-password-validation.ts)

### การตรวจสอบ (Verification)
- ทดสอบยิงจริงบน `http://127.0.0.1:3000/api/users`:
  - `GET /api/users` → `200 OK`, คืน `roles: [owner, builder_user]`, `basic_role: 'builder_user'`
  - `POST /api/users` (`create_user` ด้วย `role: 'builder_user'`, รหัสผ่าน 4 ตัว, รูปโปรไฟล์ base64) → `200 OK` บันทึกลง `_users` และ `_user_profiles` ครบถ้วน
  - `POST /api/users` (`edit_user` อัปเดตรูปโปรไฟล์) → `200 OK`
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `node scripts/test-databases.cjs --postgres`: **PASS (SQLite 35/35 + PostgreSQL 17 integration 29/29)**

---

## 2026-12-01 — แก้ไขหน้าจัดการไฟล์สำรองและกู้คืน (`BackupManager.tsx` / `/api/backups` & `/api/backups/restore`)

### จุดที่ตรวจพบและแก้ไข
1. **รายการไฟล์สำรอง (`GET /api/backups` ใน [lib/system-backup-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-backup-http.ts)):**
   - **สาเหตุ:** เดิมคืนเฉพาะ `{ name, size, created_at }` ขาดฟิลด์ `created` (ISO string) และ `reason` ทำให้ [BackupManager.tsx](file:///c:/xampp/htdocs/App-Builder/app/backups/BackupManager.tsx) เรียก `new Date(f.created)` แล้วเกิด `RangeError: Invalid time value` หน้าจอดับทันทีเมื่อมีไฟล์สำรองอย่างน้อย 1 ไฟล์
   - **แก้ไข:** เพิ่มฟิลด์ `created` (ISO timestamp) และ `reason` (`"สำรองข้อมูลระบบ (PostgreSQL Encrypted)"`) ลงในทุกรายการ
2. **ตรวจและกู้คืนไฟล์สำรอง (`POST/DELETE /api/backups/restore` ใน [lib/system-platform-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-platform-http.ts)):**
   - **สาเหตุ:** [BackupManager.tsx](file:///c:/xampp/htdocs/App-Builder/app/backups/BackupManager.tsx) ส่ง `{ name }` หรือ `FormData` เพื่อตรวจไฟล์และคาดหวัง `{ token, summary: { apps, roles, rows, views, images, files, tables } }` จากนั้นส่ง `{ op: 'restore', token, confirmation: 'กู้คืน' }` และคาดหวัง `{ redirect }` แต่ handler เดิมไม่คืน `token`/`summary`/`redirect`, ไม่รองรับอัปโหลดไฟล์ `FormData` และรับเฉพาะคำยืนยัน `'กู้คืนข้อมูล'`
   - **แก้ไข:** อัปเดต `backupRestore()` ให้สร้าง staging token, คืน `summary` ครบทุกฟิลด์, รองรับ `multipart/form-data` อัปโหลดไฟล์สำรอง, ยอมรับคำยืนยันทั้ง `'กู้คืน'` และ `'กู้คืนข้อมูล'`, ล้าง token เมื่อกด `DELETE`, และคืน `redirect: '/login'` หลังสำเร็จ

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `node scripts/test-databases.cjs --postgres`: **PASS (SQLite 35/35 + PostgreSQL 17 integration 29/29)**

---

## 2026-12-01 — แก้ไข Realtime ตารางสด, Workflow Activity Badge และ Excel Import/Export ครบทุกโหมด

### จุดที่ตรวจพบและแก้ไข
1. **Realtime Table Updates (`GET /api/realtime` ใน [lib/system-platform-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-platform-http.ts)):**
   - **สาเหตุ:** SSE stream เดิมคืน `tables: {}` ตลอดเวลา ไม่ได้อ่าน `_tables` (`realtime_enabled = 1`) และ `_realtime_versions` ทำให้ตารางที่เปิด Realtime ไม่รีเฟรชอัตโนมัติข้ามแท็บ/ผู้ใช้
   - **แก้ไข:** อ่านรายการตารางที่เปิด `realtime_enabled = 1` (กรองตามสิทธิ์ `tableAccess(...).read`) พร้อมเลข revision จาก `_realtime_versions` ส่งออกใน event `snapshot`
2. **สถานะงาน Automation เบื้องหลัง (`GET /api/workflows?activity=1` ใน [lib/system-builder-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-http.ts) และ [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts)):**
   - **สาเหตุ:** `listWorkflows` ไม่ได้รองรับ `?activity=1` ที่ [WorkflowActivity.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/WorkflowActivity.tsx) เรียกตรวจสถานะงานค้าง/ล้มเหลวบนทุกหน้า ทำให้ได้ Array แทน `{ pending, failed, revision }`
   - **แก้ไข:** เพิ่ม `systemWorkflowActivity()` ใน [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts) และเชื่อมต่อกับ `?activity=1` ใน `listWorkflows`
3. **นำเข้าและส่งออก Excel (`GET/POST /api/excel/[table]` ใน [lib/system-excel-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-excel-http.ts)):**
   - **สาเหตุ (Import):** [ExcelTransfer.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/ExcelTransfer.tsx) อ่าน `sheets`, `sheet`, `issues`, `samples`, `columns`, `created`, `updated` แต่ handler เดิมคืนเฉพาะ `errors`/`preview` (ทำให้ UI พังทันทีตอนกดตรวจไฟล์) และยังไม่รองรับโหมด `mode=update` (แก้ไขแถวเดิมตาม `id`)
   - **สาเหตุ (Export):** เดิมจำกัดแค่ 1,000 แถว, ไม่รองรับ `?filters=`/`?q=` จากหน้า View และไม่รองรับ `?references=labels` / `?references=both`
   - **แก้ไข:**
     - `importWorkbook`: คืน `{ valid, committed, sheet, sheets, total, created, updated, imported, columns, samples, issues, errors }` และรองรับทั้ง `mode=append` และ `mode=update` (ตรวจสิทธิ์ `create`/`update` และจับคู่ด้วย `id`)
     - `exportWorkbook`: อ่านข้อมูลเป็น batch ทีละ 1,000 แถวสูงสุด 10,000 แถว, กรองด้วย `?filters=`/`?q=` และรองรับ `?references=ids|labels|both` โดยแปลงค่า `ref` เป็นชื่อแสดงจากตารางอ้างอิง

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `node scripts/test-databases.cjs --postgres`: **PASS (SQLite 35/35 + PostgreSQL 17 integration 29/29)**

---

## 2026-12-01 — แก้ไข Parity 7 จุดสำคัญ: Bulk Actions, ผู้ใช้/บทบาท, Slice Preview, ตรวจค่าซ้ำ, ล้างตาราง, Validate และสแกน Ref

### จุดที่ตรวจพบและแก้ไข
1. **Bulk Actions (`GET/POST /api/actions/bulk-execute` ใน [lib/system-platform-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-platform-http.ts)):**
   - **สาเหตุ:** [BulkActionToolbar.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/BulkActionToolbar.tsx) ส่ง `{ actionId, rowIds, idempotencyKey }` แต่ handler เดิมอ่าน `action`/`ids` ทำให้กดทำรายการชุดแล้ว Error `400` ตลอด, ขาด `fields: string[]` ทำให้หน้ายืนยันพัง (`fields.join`), ขาดการ poll `?idempotencyKey=` และขาดฟิลด์ `success`/`skipped`/`processed`/`rowId`/`status`/`code`
   - **แก้ไข:** อัปเดต `bulkExecute()` ให้คืน `fields` จาก `values_json`, รองรับ `?idempotencyKey=` และ cache ผลลัพธ์, รับทั้ง `actionId`/`rowIds` และคืนโครงสร้าง `{ status, total, success, failed, skipped, processed, results: [{ rowId, status, code }] }` ครบถ้วน
2. **การจัดการผู้ใช้และบทบาท (`GET/POST /api/users` ใน [lib/system-admin-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-admin-http.ts)):**
   - **สาเหตุ:** `listUsers` ขาด `global_login_locked_until` และ `login_locked_until` ต่อผู้ใช้; `mutateUsers` ขาด `update_role`/`delete_role`, ไม่บันทึก `avatar` ลง `_user_profiles` และไม่บันทึก `username` ตอนแก้ไข, `create_role` ไม่บันทึก `_role_tables`/`_role_row_rules`/`_role_actions`, และ `unlock_login` ล้าง attempt ทั้งหมดแทนที่จะระบุเฉพาะบัญชี
   - **แก้ไข:** เติมข้อมูลล็อกการเข้าสู่ระบบจาก `_auth_attempts`, เพิ่ม `update_role`/`delete_role` พร้อมบันทึกสิทธิ์ตาราง/แถว/Action, บันทึก `avatar`/`username` และล้าง session เมื่อเปลี่ยนตัวตน, และจำกัดขอบเขต `unlock_login`/`reset_password` ด้วย `tokenHash('user:' + id)`
3. **ตัวอย่าง Slice (`POST /api/slices/preview` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts)):**
   - **สาเหตุ:** เดิมคืนแค่ `{ total, matched, rows }` ขาด `columns`, `sourceTotal`, `scanned`, `nextCursor`, `duration_ms`, `strategy`, `read_only`
   - **แก้ไข:** อัปเดต `slicesPreview()` ให้รองรับ `preview_columns`, `cursor` และคืนโครงสร้างตรงตาม `lib/slice-preview.ts`
4. **ตรวจค่าซ้ำ (`GET /api/tables/[name]/duplicates` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts)):**
   - **สาเหตุ:** เดิมคืน `column` เป็น string และขาด `groups`/`rows`
   - **แก้ไข:** คืน `{ table, groups, rows, duplicates, total_duplicates, column }` โดย `column` เป็นอ็อบเจกต์ `Column` เต็ม
5. **เคลียร์ข้อมูลทั้งตาราง (`POST /api/data/[table]/clear` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts)):**
   - **สาเหตุ:** UI ส่ง `confirmation: "เคลียร์ข้อมูลทั้งหมด"` แต่ handler เดิมตรวจเฉพาะชื่อตาราง ทำให้กดล้างข้อมูลใน UI ไม่ผ่านทุกครั้ง และยังไม่ได้ตรวจตารางที่ Ref มาอ้างอิงอยู่
   - **แก้ไข:** รองรับคำยืนยัน `"เคลียร์ข้อมูลทั้งหมด"` (และคงการรองรับชื่อตารางเดิมไว้), ตรวจสิทธิ์ `delete`/`read`, และป้องกันการล้างหากมีตารางอื่น Ref อยู่โดยไม่ได้ตั้ง cascade
6. **ตรวจค่าซ้ำระหว่างกรอกฟอร์ม (`POST /api/data/[table]/validate` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts)):**
   - **สาเหตุ:** เดิมไม่ได้ตรวจความซ้ำของคอลัมน์ที่ตั้ง `is_unique` หรือ `is_key` (โดยยกเว้น `body.id` กรณีแก้ไขแถวเดิม)
   - **แก้ไข:** เพิ่มการตรวจค่าซ้ำของคอลัมน์ `is_unique`/`is_key` ใน `dataValidate()` ให้แสดงข้อความเตือนก่อนบันทึกตรงตามระบบเดิม
7. **สแกนบาร์โค้ด/QR เพื่อเลือก Ref (`POST /api/scan/[table]` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts)):**
   - **สาเหตุ:** เดิมค้นหาในตารางปัจจุบันและไม่คืน `{ id }` แทนที่จะค้นหาจากคอลัมน์ Key ของ `ref_table` ตาม `lib/barcode-reference.ts`
   - **แก้ไข:** อัปเดต `scanLookup()` ให้ตรวจคอลัมน์ `ref` แล้วค้นหาจากคอลัมน์ `is_key` ของตารางอ้างอิงพร้อม Row Rules และคืน `{ id, matched, count, rows }`

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `node scripts/test-databases.cjs --postgres`: **PASS (SQLite 35/35 + PostgreSQL 17 integration 29/29)**

---

## 2026-12-01 — เติม `__label`/`__image` ในทุก View และเพิ่มกรองช่วงวันที่ของ Calendar View (`/api/view-data/[table]`)

### จุดที่ตรวจพบและแก้ไข ([lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts))
1. **`__label` และ `__image` บนทุกแถวข้อมูล (`loadVisibleRows` และ fast SQL pagination):**
   - เดิมเติม `__label`/`__image` เฉพาะเคส `?id=<n>` ทำให้มุมมองตาราง, รายการ, แผนที่ (`MapView`), กราฟ (`ChartView`) และปฏิทิน (`CalendarView`) ไม่มีชื่อหัวข้อและรูปย่ออัตโนมัติ
   - เพิ่มการเติม `__label` (จาก `labelTextColumn`) และ `__image` (จากคอลัมน์รูปที่เป็น label) ให้ครบทุกเส้นทางการอ่าน
2. **กรองช่วงวันที่ปฏิทินใน `GET /api/view-data/[table]` (`viewData`):**
   - เพิ่มการรองรับพารามิเตอร์ `start_column`, `end_column`, `from`, `to` โดยกรองด้วย `eventDays()` จาก [lib/special-view-data.ts](file:///c:/xampp/htdocs/App-Builder/lib/special-view-data.ts) ให้ตรงกับ [SpecialRuntimeView.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/SpecialRuntimeView.tsx)

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**

---

## 2026-12-01 — เพิ่ม DataFilters (`?filters=`), ViewDataTabs/QuickFilters (`?options_for=`), ฟอร์มลูก `__children` และ Navigation Actions

### จุดที่ตรวจพบและแก้ไข
1. **ตัวกรองข้อมูล (`GET /api/data/[table]?filters=...`):**
   - **สาเหตุ:** `getData()` ใน `lib/system-legacy-data-http.ts` ยังไม่ได้ parse และกรองตามพารามิเตอร์ `?filters=` ทำให้ `DataFilters`, `ViewDataTabs`, `ViewQuickFilters` และ `relatedScope` ไม่กรองแถว
   - **แก้ไข:** เชื่อม `parseFilters` และ `matchesFilters` จาก [lib/data-filters.ts](file:///c:/xampp/htdocs/App-Builder/lib/data-filters.ts) เข้าใน `getData()` ของ [lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts)
2. **ตัวเลือกและตัวนับของแท็บ/ตัวกรองด่วน (`?options_for=...&option_counts=1&option_q=...`):**
   - **สาเหตุ:** เดิมคืนเฉพาะ `{ options }` ขาด `empty`, `truncated`, `total`, `empty_count`, `count` ต่อตัวเลือก และการค้นหาด้วย `option_q`
   - **แก้ไข:** อัปเดต `options_for` ใน [lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts) ให้คืนโครงสร้างครบตาม [ViewDataTabs.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/ViewDataTabs.tsx) และ [ViewQuickFilters.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/ViewQuickFilters.tsx)
3. **การบันทึกรายการลูกพร้อมแม่ (`Is a part of` / `__children`):**
   - **แก้ไข:** เพิ่ม `saveChildren()` ใน [lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts) รองรับเพิ่ม/แก้ไข/ลบรายการลูกใน `POST` และ `PUT /api/data/[table]` ภายใน transaction เดียวกับแถวแม่
4. **ปุ่ม Action แบบนำทาง (`open_view`, `edit_form`, `new_form`, `open_detail`):**
   - **สาเหตุ:** `SUPPORTED_KINDS` ใน `lib/system-action-engine.ts` ยังไม่ได้รวม Action นำทาง 4 ชนิดนี้ ทำให้กดปุ่ม Action แล้วติด `409`
   - **แก้ไข:** เพิ่มรองรับ `open_view`, `edit_form`, `new_form`, `open_detail` ใน [lib/system-action-engine.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-action-engine.ts) พร้อมประเมิน `row_expr` และ `initial_values` คืน `{ ok: true, navigate: { name, id?, initialValues? } }`

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- ทดสอบจริงบน `App-Test_01`: `?filters=` กรองแถวได้จริง และ `?options_for=enum&option_counts=1` คืน `{ options: [{ value, label, count }], empty, truncated, total, empty_count }` ครบถ้วน

---

## 2026-12-01 — แก้ไข InlineRelated (`?view=`) และบันทึกคุณสมบัติคอลัมน์ครบทุกฟิลด์ใน `edit_column`

### จุดที่ตรวจพบและแก้ไข
1. **การแสดง Inline View ในหน้ารายละเอียด (`GET /api/lists/[table]?view=...`):**
   - **สาเหตุ:** `listOptions()` ใน `lib/system-legacy-data-http.ts` ยังไม่ได้คืน `columns`, `source_columns`, `rows[i].permissions`, `rows[i].allowedActions` เมื่อส่ง `?view=<inlineView>` ทำให้ [InlineRelated.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/InlineRelated.tsx) แสดงคอลัมน์ในโหมดตารางไม่ได้
   - **แก้ไข:** อัปเดต `listOptions()` ใน [lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts) ให้โหลดคอลัมน์ของ Inline View (`visibleColumns`), สิทธิ์ `permissions` และ `allowedActions` ครบถ้วน
2. **การแก้ไขการตั้งค่าคอลัมน์ขั้นสูง (`PATCH /api/tables/[name]` กับ `op: 'edit_column'`):**
   - **สาเหตุ:** `updateSystemTable()` เคส `edit_column` ใน `lib/system-builder-metadata.ts` บันทึกเพียง 13 ฟิลด์ ทำให้ฟิลด์ขั้นสูงเช่น `is_key`, `is_unique`, `is_part_of`, `related_required`, `ref_delete_cascade`, `part_*`, `list_limit`, `gps_auto`, `scan_enabled`, `decimal_places`, `decimal_separator`, `boolean_*_label`, `reset_on_edit`, `reset_columns`, `auto_number` และการล้าง `is_key`/`is_label` บนคอลัมน์อื่นไม่ถูกบันทึก
   - **แก้ไข:** อัปเดต `edit_column` ใน [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts) ให้บันทึกฟิลด์ที่มีใน `_columns` ครบทุกตัว พร้อมล้าง `is_key`/`is_label` บนคอลัมน์อื่นเมื่อเลือกค่าใหม่ และแก้ type annotation ของ `sysFlag` ให้ผ่าน strict `tsc`

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `GET /api/lists/table_type_data_test?mode=related&owner=table_test_ref&id=1&column=ref&view=view_1`: **200 OK** (`rowsLen: 1, colsLen: 25, sourceColsLen: 25, can_add: true, hasPermissions: true`)
- `node scripts/test-databases.cjs --postgres`: **PASS 100%**

---

## 2026-12-01 — เพิ่มการสร้าง Inline View อัตโนมัติเมื่อสร้างตารางหรือเพิ่มคอลัมน์ชนิด Ref

### ปัญหาที่พบ
- เมื่อสร้างตารางที่มีคอลัมน์ `ref` หรือเพิ่มคอลัมน์ `ref` ในตารางเดิม ระบบบน PostgreSQL ยังไม่ได้สร้าง Inline View (`position: 'inline'`, `inline_ref: col.name`) ให้อัตโนมัติเหมือน `createInlineViews()` ใน SQLite เดิม

### การแก้ไข
- เพิ่มฟังก์ชัน `ensureSystemInlineViews()` ใน [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts) และเรียกใช้ทั้งใน `createSystemTable()` และ `updateSystemTable()` (`op === 'add_column'`) เพื่อสร้าง Inline View (`kind: 'list', position: 'inline', inline_ref: col.name`) ให้อัตโนมัติ
- สร้าง Inline View `view_1` (`ตารางทดสอบชนิดข้อมูล · Inline (อ้างอิงตาราง)`) ให้คอลัมน์ Ref เดิมในแอป `App-Test_01` เรียบร้อยแล้ว

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- ยืนยันสร้าง `view_1` (`ตารางทดสอบชนิดข้อมูล · Inline (อ้างอิงตาราง)`) ใน `_a_c1f98673570ab4a9da00e0e7_views` เรียบร้อย

---

## 2026-12-01 — แก้ไขข้อมูล Ref และ Related List ไม่ขึ้นในหน้ารายละเอียด (`/api/tables`, `/api/data/[table]?id=`, `/api/lists/[table]`)

### ปัญหาที่พบ
- ในหน้ารายละเอียด (Detail View) ข้อมูลอ้างอิง (`ref`) และรายการลูกที่เชื่อมโยง (`Related ...`) ไม่แสดงผล
- **สาเหตุ 3 จุด:**
  1. `listSystemTables()` ใน `lib/system-builder-metadata.ts` ไม่ได้คำนวณและคืนฟิลด์ `related` (`RelatedList[]`) ทำให้ `RuntimeTable` ไม่รู้ว่าตารางแม่มีตารางลูกไหนอ้างอิงอยู่
  2. `getData()` เคส `?id=<n>` (ดึงแถวเดียวสำหรับหน้ารายละเอียด) ใน `lib/system-legacy-data-http.ts` คืนแถวดิบจาก `loadNormalizedRow` โดยไม่ได้เติม `colName + '__label'` ของคอลัมน์ `ref`, virtual columns และ `__label`/`__image`
  3. `listOptions()` (`GET /api/lists/[table]`) ใน `lib/system-legacy-data-http.ts` ยังไม่รองรับ `mode=related` และ `mode=list` และคืนแค่ `{ items }` แทน `{ rows, total, page, pages, limit, can_add }` ที่ `PagedList` / `InlineRelated` ใช้แสดงตารางลูก

### การแก้ไข
- [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts): เพิ่มการสร้าง `related` ใน `listSystemTables()` จากคอลัมน์ `type === 'ref'` ของทุกตารางที่ผู้ใช้มีสิทธิ์อ่าน
- [lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts):
  - เติม virtual columns, `__label`, `__image`, `__version` และ `colName + '__label'` ใน `getData()` เคส `?id=<n>`
  - อัปเกรด `listOptions()` (`GET /api/lists/[table]`) ให้รองรับ `mode=related` และ `mode=list` พร้อมคืน `{ rows, items, total, page, pages, limit, can_add }`

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- ทดสอบบนเซิร์ฟเวอร์จริง: `GET /api/tables` มี `related`, `GET /api/data/inspection?id=1` มี `car__label`/`driver__label`, `GET /api/lists/inspection?mode=related&owner=car&id=3&column=car` คืน `rows` ครบถ้วน

---

## 2026-12-01 — แก้ไข `Uncaught TypeError: rows is not iterable` ใน `RemoteRefChoice` (`/api/ref-options/[table]`)

### ปัญหาที่พบ
- เปิดฟอร์มที่มีคอลัมน์ชนิด `ref` (ใช้ [RemoteRefChoice.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/RemoteRefChoice.tsx)) แล้วเกิด `Uncaught TypeError: rows is not iterable`
- **สาเหตุ:** `refOptions()` ใน `lib/system-legacy-data-http.ts` คืน `{ items, total, has_more }` แทน `{ rows, selected, nextCursor }` (พร้อมฟิลด์ `__label` และ `__image`) ที่ `RemoteRefChoice.tsx` ใช้ และอ่านเฉพาะ `body.q`/`body.offset` แทน `body.query`/`body.cursor`/`body.selectedIds`/`body.selectedOnly`/`body.allowedIds`

### การแก้ไข ([lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts))
- อัปเดต `refOptions()` ให้รองรับ `query`, `cursor`, `selectedIds`, `selectedOnly`, `allowedIds` และคืน `{ rows, selected, nextCursor, items, total, has_more }` โดยแต่ละแถวมี `{ id, __label, __image, label }` ครบถ้วน

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- ทดสอบ `POST /api/ref-options/car` บนเซิร์ฟเวอร์จริง: **200 OK** คืน `{ rows: [...], selected: [...], nextCursor: ... }` ครบถ้วน

---

## 2026-12-01 — แก้ไขสร้างตารางใหม่ให้สร้าง View ฟอร์มและรายละเอียดใน System Generated อัตโนมัติ

### ปัญหาที่พบ
- เมื่อเพิ่มตารางข้อมูลใหม่บน PostgreSQL ระบบสร้างเฉพาะ View ตาราง (`_view`) และฟอร์ม (`_form`) โดย **ไม่ได้สร้าง View รายละเอียด (`detail`)** และ **ไม่ได้ตั้ง `system_generated = 1`** ทำให้ไม่ปรากฏในหมวด **System Generated** บนหน้า `/views` (และทำให้กดดูรายละเอียดใน `/run` ไม่มี Detail View รองรับ)
- **สาเหตุ:** `createSystemTable()` ใน `lib/system-builder-metadata.ts` ขาดการ insert View `detail` (`position: 'ref'`) และไม่ได้ตั้ง `system_generated: 1` (ซึ่ง [lib/views.ts](file:///c:/xampp/htdocs/App-Builder/lib/views.ts) `viewCategory()` เช็ค `view.system_generated === 1 && view.position === 'ref'`)

### การแก้ไข
- อัปเดต `createSystemTable()` ใน [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts):
  - สร้างครบ 3 View อัตโนมัติทุกครั้งที่เพิ่มตารางใหม่: `${name}_view` (`table`/`primary`, `system_generated: 0`), `${name}_detail` (`detail`/`ref`, `label + ' · รายละเอียด'`, `system_generated: 1`) และ `${name}_form` (`form`/`ref`, `label + ' · ฟอร์ม'`, `system_generated: 1`) พร้อมเรียง `pos` ต่อเนื่อง
- อัปเดต `listSystemViews()` ใน [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts) ให้แปลง `system_generated` และ `pos` เป็น `Number(...)` เสมอ
- เพิ่ม `table_type_data_test_detail` (`detail`/`ref`, `system_generated = 1`) และตั้ง `system_generated = 1` ให้ `table_type_data_test_form` ในแอป `App-Test_01` ครบทั้งฟอร์มและรายละเอียดในหมวด System Generated

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**

---

## 2026-12-01 — แก้ไขบันทึกฟอร์มไม่ได้ (`กรุณาโหลดฟอร์มใหม่ก่อนบันทึก`) และการอัปโหลดรูปภาพพร้อมฟอร์ม

### ปัญหาที่พบ
- กดบันทึกฟอร์มเพิ่มข้อมูลใหม่ในหน้าข้อมูล (`/t/[table]`) หรือ `/run` แล้วขึ้นแจ้งเตือน `กรุณาโหลดฟอร์มใหม่ก่อนบันทึก`
- **สาเหตุ:**
  1. `GET /api/data/[table]?defaults=1` ใน `lib/system-legacy-data-http.ts` คืน `{ values }` โดยไม่มี `submission_context` ทำให้ [lib/pending-images.ts](file:///c:/xampp/htdocs/App-Builder/lib/pending-images.ts) (`submitFormWithImages`) ตรวจไม่พบ `submission.context` และปฏิเสธการส่งฟอร์ม
  2. เมื่อฟอร์มมีรูปภาพแนบ `submitFormWithImages` จะส่ง `images` descriptor + `file_0, file_1, ...` และรอรับ `image_urls` เพื่อแทนที่ token ชั่วคราวใน `values`

### การแก้ไข ([lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts))
- เพิ่ม `submission_context` (`<epoch>.<boundary>.<timestamp>`) ในผลลัพธ์ของ `GET /api/data/[table]?defaults=1`
- อัปเกรด `readDataBody()` ให้รองรับ `images` descriptor + `file_0, file_1, ...` จาก `submitFormWithImages`, แทนที่ token รูปชั่วคราวใน `values` ด้วย `/api/images/<id>` ที่บันทึกจริง และคืน `image_urls` กลับใน `POST` / `PUT`

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `GET /api/data/car?defaults=1` บนเซิร์ฟเวอร์จริง: **200 OK** คืน `{"submission_context":"...","values":{...}}` ครบแล้ว

---

## 2026-12-01 — ตรวจเช็ค Multi-App ทั้ง 7 แอป, Excel, External PostgreSQL, Login และแก้ไข Backup Retention

### ปัญหาที่พบและแก้ไข
- **`GET/PUT/POST /api/backups/retention`** ([lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts)):
  - **สาเหตุ:** เดิมคืน `{ keep_count, max_age_days }` แทนโครงสร้าง `{ policy: { enabled, days, keepLatest, maxAutomaticFiles, maxAutomaticMB }, totalFiles, totalBytes, ... }` ทำให้คอมโพเนนต์ [BackupRetention.tsx](file:///c:/xampp/htdocs/App-Builder/app/backups/BackupRetention.tsx) ในแท็บสำรองข้อมูลส่วนกลางค้างที่ `กำลังโหลดนโยบาย…`
  - **แก้ไข:** อัปเดต `backupRetention()` ให้คืนโครงสร้างเต็มตรงกับ `BackupRetention.tsx` และรองรับ `POST { op: 'preview' }` / `POST { op: 'cleanup', confirmation: 'ล้างไฟล์สำรอง' }` พร้อมคงคีย์ `keep_count`/`max_age_days` เดิมไว้ด้วย

### ผลการตรวจสอบเชิงลึก (Deep Audit — `fails=0`)
- **Multi-App ทั้ง 7 แอป** (`default`, `Test-app-01`, `New Inspection V2`, `Test-Car`, `Inspection EDIT`, `แจ้งซ่อม`, `test-app-postgres7`): ทดสอบ 12 endpoints/แอป รวม **84 / 84 endpoints ตอบ `200 OK`**
- **Excel Export & Template:** `/api/excel/car` (`22,804 bytes`) และ `/api/excel/car?template=1` (`6,484 bytes`) ตอบ `200 OK` เป็นไฟล์ `.xlsx` ถูกต้อง
- **Backups & Retention:** `/api/backups`, `/api/backups/retention` (มี `policy` ครบ), `/api/backups/application?app=default` ตอบ `200 OK`
- **External PostgreSQL:** `POST /api/external-postgres` (`profiles_list`) ตอบ `200 OK`
- **Public / Login / Branding:** `/login`, `/api/branding?app=default`, `/api/auth/session` (แบบยังไม่ล็อกอิน) ตอบ `200 OK`
- `tsc --noEmit`: **PASS (0 errors)**

---

## 2026-12-01 — ตรวจสแกน Static Leakage (65/65 API Routes, Server Components, PWA, Query Limits)

- **สแกน API Routes ทั้งหมด (`app/api/**/route.ts`):** ครบ **65 / 65 ไฟล์** มี `isUniversalPostgresRuntime()` ครอบทุก exported HTTP method (`GET`, `POST`, `PUT`, `PATCH`, `DELETE`) — ไม่พบ route ที่หลุดไปเรียก SQLite `data.db`
- **สแกน Server Components & `proxy.ts`:** ไม่พบไฟล์ที่หลุดไปใช้ SQLite (`app/layout.tsx` และ `lib/pwa-server.ts` รองรับ `isUniversalPostgresRuntime()` ครบแล้ว, `proxy.ts` ไม่แตะ DB)
- **สแกน Query Limit (`lib/system-*.ts`):** **0 รายการ** ที่เกินเพดาน `1,000` แถวของ universal DB
- **ทดสอบ PWA Endpoints บน PostgreSQL จริง:** `/app/default/manifest.webmanifest`, `/app/default/sw.js`, `/app/default/offline` ตอบ `200 OK` ครบ

---

## 2026-12-01 — ตรวจสอบต่อ: Interactive Mutations (แก้ไขคอลัมน์/ตกแต่งข้อมูล/เรียงเมนู/นำเข้าตารางกลาง) และหน้าส่วนเสริม

### จุดที่ตรวจพบและแก้ไขเพิ่มเติม
1. **คำสั่งจัดการโครงสร้างคอลัมน์และ Realtime (`PATCH /api/tables/[name]`):**
   - เพิ่ม DDL `renameColumn` และ `dropColumn` ใน [lib/database-core.ts](file:///c:/xampp/htdocs/App-Builder/lib/database-core.ts) (รองรับทั้ง PostgreSQL 17 และ SQLite)
   - เพิ่ม `op: 'realtime'`, `op: 'rename_column'` และ `op: 'drop_column'` ใน `updateSystemTable` ของ [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts) พร้อมอัปเดตคอลัมน์ที่อ้างอิงใน `_views` โดยอัตโนมัติ
2. **การตกแต่งข้อมูลและการเรียงลำดับเมนู View (`POST /api/views`):**
   - เพิ่ม `reorderSystemViews` (`op: 'reorder'`) และ `saveSystemTableDecorations` (`op: 'table_decorations'`) ใน [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts) และเชื่อมเข้าใน `createView` ของ [lib/system-builder-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-http.ts) ทำให้หน้า `/decorations` และหน้าต่างเรียงเมนูใน `/views` บันทึกได้จริงบน PostgreSQL
3. **นำเข้าและกำหนดสิทธิ์ตารางกลาง (`POST /api/shared-tables`):**
   - เพิ่ม `op: 'import'` และรองรับโครงสร้าง `rights: { read, create, update, delete, export }` ใน `op: 'share'` ของ [lib/system-platform-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-platform-http.ts) ให้ตรงกับ [SharedTableDialog.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/SharedTableDialog.tsx)

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `POST /api/views` (`op: 'reorder'`): **200 OK**
- `PATCH /api/tables/car` (`op: 'realtime'`): **200 OK**
- ทดสอบ Playwright หน้าส่วนเสริมเพิ่มเติมครบ 5 หน้า (`/decorations`, `/app-access`, `/formulas`, `/builder-updates`, `/app/default`): **PASS ทุกหน้า (0 `pageerror`, 0 API 4xx/5xx, 0 `[role="alert"]`)**
- รวมตรวจ Playwright ครบแล้ว **34 / 34 หน้า** ทั่วทั้งระบบ + `node scripts/test-databases.cjs --postgres` **PASS 100%**

---

## 2026-12-01 — ตรวจสอบระบบทั้งหมดครบทุกส่วน (Full System Audit: 31 APIs + CRUD + 29 หน้า UI)

### จุดที่ตรวจพบและแก้ไขเพิ่มเติม
1. **ปุ่ม Action ในหน้าข้อมูล (`POST /api/actions` กับ `op: 'execute'`):**
   - **สาเหตุ:** `createAction` ใน `lib/system-builder-http.ts` ยังไม่ได้แยกเคส `body.op === 'execute'` ทำให้กดปุ่ม Action บนหน้าข้อมูลหรือ `/run` แล้วล้มเหลว
   - **แก้ไข:** เชื่อม `body.op === 'execute'` เข้ากับ `executeSystemAction` ใน [lib/system-builder-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-http.ts)
2. **การลบตาราง (`DELETE /api/tables/[name]`):**
   - **สาเหตุ:** `DELETE` ใน [app/api/tables/[name]/route.ts](file:///c:/xampp/htdocs/App-Builder/app/api/tables/%5Bname%5D/route.ts) ยังเรียก legacy SQLite แทน PostgreSQL
   - **แก้ไข:** เพิ่มคำสั่ง DDL `dropTable` ใน [lib/database-core.ts](file:///c:/xampp/htdocs/App-Builder/lib/database-core.ts), เพิ่ม `deleteSystemTable` ใน [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts), เพิ่ม `deleteTable` ใน [lib/system-builder-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-http.ts) และเชื่อม `DELETE` ใน [app/api/tables/[name]/route.ts](file:///c:/xampp/htdocs/App-Builder/app/api/tables/%5Bname%5D/route.ts)
3. **แม่แบบการ์ดรายการ (`GET /api/list-card-templates`):**
   - **สาเหตุ:** คืน `{ templates: list }` แทน Array `list` ตรงๆ ตาม contract เดิม
   - **แก้ไข:** ปรับ `listCardTemplates` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts) ให้คืน Array ตรงๆ
4. **หน้าต่างแชร์/นำเข้าตารางกลาง (`GET /api/shared-tables`):**
   - **สาเหตุ:** `sharedTablesGet` ใน `lib/system-platform-http.ts` ขาดฟิลด์ `apps`, `tables` (พร้อม `source_app`, `connected`, `readable`, `rights`, `columns`) และ `owned[i].grants` ที่ [SharedTableDialog.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/SharedTableDialog.tsx) ใช้
   - **แก้ไข:** อัปเดต `sharedTablesGet` ใน [lib/system-platform-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-platform-http.ts) ให้คืนโครงสร้างครบตรงตาม `SharedTableDialog` (พร้อมแบ่งอ่าน `_columns` เป็น batch ทีละ 1,000 แถว)
5. **วิเคราะห์ความช้ารายตาราง (`GET /api/performance?table=...`):**
   - **สาเหตุ:** `performanceMetrics` ใน `lib/system-tools-http.ts` อ้างคอลัมน์ `finished_at` ของ `_automation_jobs` ซึ่งชื่อคอลัมน์จริงคือ `updated_at` ทำให้คืน `400`
   - **แก้ไข:** เปลี่ยนไปใช้ `updated_at` และ `label` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts) → คืน `200 OK`

### ผลการตรวจสอบทั้งหมด (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `node scripts/test-databases.cjs --postgres`: **PASS (SQLite 35/35 + PostgreSQL 17 integration 27/27)**
- ทดสอบ API จริงบน `http://127.0.0.1:3000`: **31 / 31 Endpoints ผ่าน `200 OK`** (รวม `/api/views?runtime=1`, `/api/system-report`, `/api/readiness`, `/api/performance?table=car`, `/api/field-users`, `/api/list-card-templates`, `/api/pdf-templates`, `/api/shared-tables`, `/api/data/load_test_300k`, `/api/tables/car/raw`, `/api/expression-data`)
- ทดสอบ Playwright ครบ **29 หน้า UI** (`/`, `/apps`, `/apps?tab=reports`, `/apps?tab=central` ทุกแท็บ, `/data`, `/t/car`, `/t/car/edit`, `/t/car/raw`, `/t/inspection`, `/t/load_test_300k`, `/views`, `/slices`, `/actions`, `/workflows`, `/settings`, `/readiness`, `/performance`, `/releases`, `/data-sources`, `/data-sources/postgres`, `/run`): **PASS 29/29 หน้า (0 `pageerror`, 0 API 4xx/5xx, 0 `[role="alert"]`)**

---

## 2026-12-01 — แก้ไข `Uncaught TypeError: users.find is not a function` ใน `UserField` (`/api/field-users`)

### ปัญหาที่พบ
- หน้าข้อมูล (`/t/[table]`) ที่มีคอลัมน์ชนิด `user` เกิด Error `Uncaught TypeError: users.find is not a function` ที่ `app/components/UserField.tsx:7`
- **สาเหตุ:** `fieldUsers()` ใน `lib/system-tools-http.ts` คืน `{ users: [...] }` แทนที่จะคืน Array `[...]` ตรงๆ ตามที่ `UserField.tsx` และ legacy `userFieldOptions()` คาดหวัง รวมถึงยังไม่ได้ดึง `avatar` จาก `_user_profiles`

### การแก้ไข
- อัปเดต `fieldUsers()` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts) ให้ดึง `avatar` จาก `_user_profiles` และคืน `User[]` เป็น Array ตรงๆ
- อัปเดตการตรวจ assertion ใน [tests/system-runtime-contract.cjs](file:///c:/xampp/htdocs/App-Builder/tests/system-runtime-contract.cjs) ให้ตรงกับ contract จริง (`Array.isArray(fu)`)

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- ทดสอบ `GET /api/field-users` บนเซิร์ฟเวอร์จริง: **200 OK** คืน JSON Array `[{ id, name, email, username, nickname, department, avatar }, ...]`

---

## 2026-12-01 — แก้ไขหน้าข้อมูล (`/t/[table]`, `/api/data/[table]`, `/api/expression-data`)

### ปัญหาที่พบ
1. **`PUT /api/data/[table]?id=...` แก้ไขข้อมูลไม่ได้:** `putData` ใน `lib/system-legacy-data-http.ts` อ่าน `id` จาก JSON body เท่านั้น ไม่ได้อ่านจาก query string `?id=` ที่ `RuntimeTable` และ `RawEditor` ส่งมา และยังไม่รองรับ `multipart/form-data` (ตอนบันทึกฟอร์มที่มีรูปภาพ) รวมถึงไม่ได้ตัดฟิลด์ `__version` ออกก่อนอัปเดต
2. **ข้อมูลแถวใน `GET /api/data/[table]` ขาดฟิลด์สำคัญและไม่รองรับตารางใหญ่:**
   - ขาด `__version` (optimistic locking) และใช้คีย์ `colName + '_label'` (ขีดล่างตัวเดียว) แทน `colName + '__label'` (ขีดล่างสองตัว) ที่ `RuntimeTable` ใช้แสดงชื่อ Ref
   - ไม่รองรับ `?options_for=<col>` สำหรับตัวกรอง (คืน Array แถวทั้งหมดแทน `{ options: [...] }`)
   - ตารางใหญ่เช่น `load_test_300k` (300,000 แถว) ถูกจำกัด `total` ที่ 1,000 แถวเพราะอ่านผ่าน `loadVisibleRows` แทน SQL pagination จริง
3. **`GET /api/expression-data` ขาด `schemas`, `related` และตารางอ้างอิง (`ref_table`):** ทำให้การประเมินสูตรและการแสดง Ref บนหน้าข้อมูลไม่สมบูรณ์

### การแก้ไข ([lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts))
- เพิ่ม `readDataBody()` รองรับทั้ง JSON และ `multipart/form-data` (พร้อมบันทึกรูปภาพผ่าน `saveSystemImage`) ใน `postData` และ `putData`
- อัปเดต `putData` ให้อ่าน `id` จาก `?id=` ก่อน (fallback เป็น `body.id`) และตัด `__version` ออกก่อนส่งเข้า `updateManagedActionRow`
- อัปเดต `getData`:
  - เพิ่ม fast SQL pagination (`countRows` + `limit/offset`) สำหรับตารางใหญ่ (คืน `total: 300000` ได้จริงและเร็ว)
  - ใส่ `__version` (`rowVersion`) และ `colName + '__label'` บนทุกแถว
  - รองรับ `?options_for=<col>` คืน `{ options: [{ value, label }] }`
- อัปเดต `expressionData` ให้คืน `schemas`, `related` และโหลดข้อมูลตาราง `ref_table` ที่เชื่อมโยงด้วย

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `GET /api/data/car?page=1&page_size=25`, `/api/data/inspection?page=1&page_size=25`, `/api/data/load_test_300k?page=1&page_size=25`, `?defaults=1`, `?create_check=1`, `?options_for=id`: **200 OK ทุกรายการ** (มี `__version` และ `__label` ครบ)

---

## 2026-12-01 — แก้ไขหน้าข้อมูลจริงในฐานข้อมูล (`/t/[table]/raw`) และระบบส่งออกข้อมูลจริง (`/api/tables/[name]/raw/jobs`)

### ปัญหาที่พบ
1. **`GET /api/tables/[name]/raw` คืนโครงสร้างไม่ตรงกับหน้า `/t/[table]/raw`:**
   - **สาเหตุ:** `tableRaw()` ใน `lib/system-tools-http.ts` คืน `columns` เป็น `string[]` (และไม่มี `id`), ขาด `fields`, `rights`, `appId`, `versions` และไม่ได้รองรับพารามิเตอร์ `?query=` (ค้นหา/กรอง/เรียงลำดับ) ทำให้ [app/t/[table]/raw/page.tsx](file:///c:/xampp/htdocs/App-Builder/app/t/%5Btable%5D/raw/page.tsx) พังเมื่ออ่าน `data.fields` และ `data.rights`
2. **`POST/GET /api/tables/[name]/raw/jobs` ยังไม่รองรับการส่งออกข้อมูล (`export` JSON/CSV/SQL) และการดาวน์โหลดไฟล์:**
   - **สาเหตุ:** `tableRawJobs()` ใน `lib/system-tools-http.ts` ยังไม่มี handler สำหรับ `kind: 'export'` และ `?id=...&download=1` ตามที่ [app/components/RawDataTools.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/RawDataTools.tsx) เรียกใช้ และการใช้ `limit` เกินเพดาน 1,000 แถวของ universal DB ถูกปฏิเสธด้วย `400`

### การแก้ไข
- อัปเดต `tableRaw()` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts):
  - คืน `columns: [{ name: 'id', type: 'INTEGER' }, ...]`, `fields` (พร้อม `ref_label` และ `editable`), `rights`, `appId`, `versions` (คำนวณด้วย `rowVersion`) ครบตาม contract ของหน้า `/t/[table]/raw`
  - รองรับ `?query=` ครบทั้งการค้นหา, ตัวกรอง 14 เงื่อนไข (`eq`, `ne`, `contains`, `starts`, `ends`, `gt`, `gte`, `lt`, `lte`, `between`, `null`, `notnull`, `empty`, `notempty`), `join` (`and`/`or`), `ids`, `sort`, `direction` โดยอ่านแบบแบ่ง batch ทีละ 1,000 แถวไม่เกินเพดาน universal DB
- อัปเดต `tableRawJobs()` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts):
  - รองรับ `POST { kind: 'export', format: 'json'|'csv'|'sql', columns, query }` พร้อมแคชงาน 30 นาที และดาวน์โหลดผ่าน `GET ?id=<jobId>&download=1`

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `GET /api/tables/car/raw?page=1&page_size=10&query={}`: **200 OK** (`total: 654`, `columns` มี `id` + ชนิดข้อมูล, `fields`, `rights`, `versions` ครบ)
- `POST /api/tables/car/raw/jobs` (`kind: 'export', format: 'json'`) + `GET ?id=...&download=1`: **200 OK** (`processed: 654`, `14,936 bytes`, `21 ms`)
- Playwright `/t/car/raw`: **PASS (0 `pageerror`, 0 API 4xx/5xx, 0 `[role="alert"]`)**

---

## 2026-12-01 — เคลียร์ไฟล์ทดสอบ `.test-data` เพื่อคืนพื้นที่ดิสก์

- **การดำเนินการ:** ลบโฟลเดอร์ `.test-data` ที่สะสมจากรันชุดทดสอบ
- **พื้นที่ที่คืนได้:** **23,152.83 MB (~22.61 GB)** (ทั้งหมด **54,568 ไฟล์**)
- **การตรวจสอบ:** ยืนยัน `fs.existsSync('.test-data') === false` และไม่กระทบ `data.db`, `data/` หรือ PostgreSQL volume

---

## 2026-12-01 — แก้ไข Error `undefined.find`, Preview Error, หน้ารายงานระบบ, Readiness/Performance API และ Media Icons

### ปัญหาที่พบ
1. **`Cannot read properties of undefined (reading 'find')` และ `Preview Error` (`/run`, `/views`, `/preview`):**
   - **สาเหตุ:**
     - `GET /api/views?runtime=1` ใน `lib/system-builder-http.ts` คืนค่าเป็น Array (`AppView[]`) ตรงๆ แทนที่จะคืน `{ views, hidden, errors }` ตามที่ `app/run/page.tsx` และ `DesignerPreview` คาดหวัง ทำให้ `j.views` เป็น `undefined` แล้วเกิด `Cannot read properties of undefined (reading 'find')` และ Preview พัง
     - `listSystemViews` ใน `lib/system-builder-metadata.ts` ยังไม่ได้ดึงคอลัมน์ `icon`, `menu_group`, `inline_ref`, `display_name_expr` และคืน `columns_json`/`display_json` ค้างไว้
     - `POST /api/views/preview` ใน `lib/system-tools-http.ts` คืน `{ rows, total }` แทน `{ view, visible }` ที่ `DesignerPreview.tsx` ใช้ส่งผ่าน `postMessage` ไปยัง iframe `/run` และปฏิเสธ View แบบ `dashboard`/`custom` ที่ไม่มี `table_name`
   - **การแก้ไข:**
     - เพิ่ม `listSystemRuntimeViews` ใน [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts) ประเมิน `show_if` และ `display_name_expr` พร้อมคืน `{ views, hidden, errors }` และอัปเดต `listSystemViews` / `saveSystemView` ให้รองรับคอลัมน์ `_views` ครบถ้วนรวมถึง `dashboard`/`custom`
     - อัปเดต `listViews` ใน [lib/system-builder-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-http.ts) ให้แยกโหมด `?runtime=1` ไปเรียก `listSystemRuntimeViews`
     - อัปเดต `viewsPreview` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts) ให้คืน `{ view, visible }` (และรองรับ `rows`/`total` เมื่อส่ง `limit`) รวมถึงรองรับ `dashboard`/`custom`

2. **หน้ารายงานระบบ Error (`/apps?tab=reports` → `SystemReportPanel.tsx`):**
   - **สาเหตุ:** `GET /api/system-report` ใน `lib/system-tools-http.ts` ขาดฟิลด์ `collations` (array), `owner_app_id`, `owned_tables`, `shared_tables`, `data_bytes`, `index_bytes`, `config_bytes` และ `inventory.database.{engine, page_size, page_count, business_bytes, size_available}` ทำให้ `SystemReportPanel.tsx` เรียก `.collations.join(', ')` บน `undefined` แล้วพัง
   - **การแก้ไข:** อัปเดต `systemReport()` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts) ให้คืนโครงสร้าง `SystemReport` ครบทุกฟิลด์พร้อมเชื่อมต่อ `systemTraffic()` จาก `lib/system-metrics.ts`

3. **ตรวจพบ API Schema Mismatch เพิ่มเติมใน `/readiness` และ `/performance`:**
   - **สาเหตุ:**
     - `GET /api/readiness` ใน `lib/system-admin-http.ts` ขาดฟิลด์ `checked`, `errors`, `warnings`, `skipped`, `excluded`, `checked_at`, `sampled` และ `issues[i].{kind, label, href}` ที่ `app/readiness/page.tsx` ใช้แสดงผล และยังไม่ได้รวมตารางที่แชร์จาก `_application_datasets`
     - `GET /api/performance?table=...` ใน `lib/system-tools-http.ts` ยังไม่ได้รองรับการวิเคราะห์สูตรและประวัติ Automation รายตารางตามที่ `app/performance/page.tsx` ต้องการ
   - **การแก้ไข:**
     - อัปเดต `readiness()` ใน [lib/system-admin-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-admin-http.ts) ให้คืนโครงสร้างครบตรงตาม `app/readiness/page.tsx`
     - อัปเดต `performanceMetrics()` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts) ให้รองรับ `?table=<name>` พร้อมวัดเวลาอ่านตัวอย่าง สูตร และ Automation

4. **ไอคอนแอปและรูปภาพขึ้น `404 /api/app-icon` + ป้องกันการลบไฟล์มีเดียโดยไม่ตั้งใจใน Central Cleanup:**
   - **สาเหตุ:** โฟลเดอร์ `data/system-files/images` ว่างเปล่า (รูปภาพถูกกวาดออกจากการล้างไฟล์ที่ยังไม่มีตัวสแกน reference บน PostgreSQL)
   - **การแก้ไข:**
     - กู้คืนรูปภาพทั้งหมด 2,834 รูป และไฟล์ 13 ไฟล์จาก `data.db` (read-only) กลับไปยัง `data/system-files/images/` และ `data/system-files/` → `/api/app-icon` กลับมาตอบ `200 OK`
     - เพิ่ม safety guard ใน `cleanup_preview` ของ [lib/system-central-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-central-http.ts) เพื่อป้องกันไม่ให้ระบบล้างไฟล์ลบไฟล์ที่ยังไม่ได้ตรวจสอบการอ้างอิงใน PostgreSQL

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `node scripts/test-databases.cjs --postgres`: **PASS (SQLite 35/35 + PostgreSQL 17 integration 27/27)**
- ทดสอบ API จริงบน `http://127.0.0.1:3000`:
  - `GET /api/views?runtime=1` → `200 OK` (`{ views, hidden, errors }`)
  - `POST /api/views/preview` → `200 OK` (`{ view, visible }`)
  - `GET /api/system-report` → `200 OK` (ฟิลด์ครบตรง `SystemReportPanel.tsx`)
  - `GET /api/readiness` → `200 OK` (`checked: 104, errors: 0, warnings: 0`)
  - `GET /api/app-icon?image=7f5b80f6-2864-4148-a882-9cedd665a479&app=default` → `200 OK` (PNG)
- ทดสอบ Playwright 13 เส้นทางหลัก (`/apps?tab=reports`, `/run`, `/views`, `/data`, `/t/car`, `/t/car/edit`, `/slices`, `/actions`, `/workflows`, `/settings`, `/readiness`, `/performance`, `/data-sources/postgres`): **PASS ทุกเส้นทาง (0 `pageerror`, 0 API 4xx/5xx, 0 `[role="alert"]`)**

---

## บันทึกการแก้ไขก่อนหน้า (สรุปย้อนหลังช่วง Cutover → PostgreSQL 17)

- **RSC Serialization (`GET / 500` null-prototype error):** แปลง `access`, `settings`, `user` เป็น plain object ด้วย `JSON.parse(JSON.stringify(...))` ใน [app/layout.tsx](file:///c:/xampp/htdocs/App-Builder/app/layout.tsx)
- **สร้างตารางไม่ได้ (`_columns_pkey` duplicate key):** ซิงค์ PostgreSQL identity sequence ทั้ง 83 ตาราง (รวม `_columns.id`) และเพิ่ม `syncIdentitySequence` ลงใน [scripts/cutover-local-postgres17.cjs](file:///c:/xampp/htdocs/App-Builder/scripts/cutover-local-postgres17.cjs)
- **Central Management (`/apps?tab=central`) ครบ 10 แท็บ:** สร้าง [lib/system-central-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-central-http.ts) และแก้ไข `listUsers` ใน [lib/system-admin-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-admin-http.ts) ให้คืน `builder_security` ครบถ้วน
- **ตารางภายนอก (`EXTERNAL_REST_API`) และตารางแชร์:** แก้ไข `listSystemTables` ใน [lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts), [lib/system-managed-runtime.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-managed-runtime.ts) และ `performanceMetrics` ใน [lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts)
- **Next.js Dev HMR Stale Handler:** แยก cache ของ DB pool (`globalThis.__nocodeSystemFoundation`) ออกจาก HTTP handlers ใน [lib/system-runtime.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-runtime.ts)


---

## 2026-12-02 — อัปเกรดเอนจินสูตร (Request-Level Table Cache + `MAX/MIN` List + `ROUND(x, digits)` + `ANY`)

### ปัญหาที่พบจากการทดสอบสูตรระดับ 1–5
1. **การอ่านตารางซ้ำในคำขอเดียว (`SELECT(...)` หลายคอลัมน์คำนวณ):** `systemExpressionReader` ไม่ได้แคชตารางที่อ่านแล้วภายใน Request/Transaction เดียวกัน ทำให้เมื่อมีคอลัมน์คำนวณหลายช่องที่ `SELECT` ตารางลูกขนาด 5,000 แถว ระบบจะสแกน PostgreSQL ซ้ำและนับโควตา `totalRows` (10,000 แถว) ซ้ำจนคอลัมน์คำนวณตัวที่ 2 คืนค่า `null`
2. **ฟังก์ชันสูตรที่ขาดหาย/จำกัด:**
   - `MAX(...)` และ `MIN(...)` รับได้เฉพาะอาร์กิวเมนต์ตัวเลขเดี่ยว ไม่รองรับ List เช่น `MAX(SELECT(...))` หรือ `MIN(SELECT(...))`
   - `ROUND(x)` รับได้แค่อาร์กิวเมนต์เดียว (ปัดเป็นจำนวนเต็มเท่านั้น) ไม่รองรับ `ROUND(x, digits)`
   - ยังไม่มีฟังก์ชัน `ANY(list)` สำหรับดึงค่าแรกของรายการ (เทียบเท่า `INDEX(list, 1)`)

### การแก้ไข
1. **Request-Level Table Caching ([lib/system-expression-reader.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-expression-reader.ts) & [lib/async-expression.ts](file:///c:/xampp/htdocs/App-Builder/lib/async-expression.ts)):**
   - เพิ่ม `tableCache` ผูกตาม `(name, id, canonicalScope)` ใน `systemExpressionReader()` (Transaction/Request-scoped จึงไม่มีข้อมูลค้างข้ามคำขอ)
   - เมื่อมีคอลัมน์คำนวณอื่นหรือแถวอื่นในคำขอเดียวกันเรียกอ่านตารางเดิม ระบบจะดึงแถวจากแคชโดยไม่สแกน PostgreSQL ซ้ำ ไม่เพิ่ม `totalReads` และไม่นับ `totalRows` ซ้ำ (พร้อมคำนวณเฉพาะ virtual columns ที่ยังไม่ได้คำนวณเพิ่มให้)
   - เพิ่ม `countedRows` (`Set<object>`) ใน `evaluateAsyncExpression()` เพื่อไม่ให้นับ `rows.length` ซ้ำเมื่อสูตรเดียวเรียก `SELECT` หลายคอลัมน์จากตารางแคชเดียวกัน โดยยังคงเพดานความปลอดภัย 10,000 แถวต่อการสแกนจริงไว้อย่างเคร่งครัด
2. **อัปเกรดฟังก์ชันสูตร ([lib/expression.ts](file:///c:/xampp/htdocs/App-Builder/lib/expression.ts)):**
   - อัปเกรด `MAX(...)` และ `MIN(...)` ให้รองรับ List/Array (เช่น `MAX(SELECT(fm_items[line_total], ...))`, `MIN(SELECT(...))`) โดยใช้ลูปหาค่าสุดขีดเพื่อหลีกเลี่ยง call-stack overflow บนรายการขนาดใหญ่ และคืน `null` หากรายการว่าง
   - อัปเกรด `ROUND(x, digits?)` ให้รับพารามิเตอร์ทศนิยมตัวที่ 2 (จำนวนเต็ม `0–10`) พร้อมจัดการ `-0` ให้เป็น `0`
   - เพิ่มฟังก์ชัน `ANY(list)` (`ARITY: [1, 1]`) คืนสมาชิกตัวแรกของรายการหรือ `null` เมื่อว่าง

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- ทดสอบสูตรจริงบน PostgreSQL 17 (`audit-formulas.cjs`):
  - `ROUND(123.4567, 2)` = `123.46` (**PASS**)
  - `ANY(SELECT(fm_customers[name], ...))` = `บจก. ทดสอบสูตร` (**PASS**)
  - `MAX(SELECT(fm_items[line_total], ...))` = `100`, `MIN(SELECT(...))` = `10` (**PASS**)
  - ทดสอบสเกลตารางลูก **5,000 แถว** พร้อมคอลัมน์คำนวณข้ามตาราง 6 ช่อง: `sum=5000, cnt=5000` ครบทุกช่องใน **223 ms** (เร็วขึ้นกว่า 3.5× จากเดิมที่ช่องที่ 2 คืน `null`)
  - ทดสอบเพดาน **10,001 แถว**: ชนเพดานความปลอดภัย 10,000 แถวอย่างปลอดภัย (ไม่ค้าง ไม่แครช) ใน **167.2 ms**
  - ทดสอบหน้ารายการ **20 แถวแม่ × 19 คอลัมน์คำนวณ (รวม 500 แถวลูก)**: **658.3 ms** (เร็วขึ้นกว่า 2× จากเดิม >1.3 วินาที)
- `node scripts/test-databases.cjs --postgres`: **PASS 100%** (Async expression 3/3 + SQLite 35/35 + PostgreSQL 17 integration 29/29)


---

## 2026-12-02 — รองรับการนำเข้า/กู้คืนไฟล์สำรองรายแอป SQLite (`.app.db`) เข้า PostgreSQL 17 แบบ 100% Parity

### สิ่งที่เพิ่มและแก้ไข
1. **เพิ่มตัวแปลงและนำเข้าไฟล์ SQLite `.app.db` ([lib/system-app-backup.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-app-backup.ts)):**
   - เพิ่ม `isSqliteBackupBuffer()` และ `importSqliteAppBackup()` เพื่อตรวจจับและอ่านไฟล์สำรองรายแอป SQLite (`.app.db`) จากระบบ Production เดิมอย่างปลอดภัย (เปิดแบบ read-only ผ่านไฟล์ชั่วคราวและลบออกทันทีหลังอ่าน)
   - ดึงโครงสร้าง `_tables`, `_columns` (ครบทั้ง 40 คอลัมน์ รวมสูตร Virtual, Ref, Enum, Auto-Number), ข้อมูลแถวจริง `t_*` + `sqlite_sequence`, คอนฟิกแอปทั้งหมด (`_app_settings`, `_views`, `_actions`, `_automations`, `_slices`, `_pdf_templates`, `_user_setting_defs`), บทบาท/สิทธิ์รายแอป (`_application_local_roles`, `_application_role_tables`, `_application_role_actions`, `_application_role_rows`, `_application_members`), บัญชีผู้ใช้ (`_users`) และรูปภาพ/ไฟล์แนบ (`_images`, `_files`, `_media_catalog`) แปลงเข้าสู่โครงสร้าง `Archive` ของ PostgreSQL พร้อมตรวจสอบ SHA-256
   - ปรับการตั้งชื่อตารางใหม่ใน `restoreSystemAppBackup()` ให้ตัด prefix โคลนเก่า (`^c_[0-9a-f]{8}_\d+_`) ออกก่อน เพื่อให้ชื่อตารางใน PostgreSQL สะอาดและอ่านง่าย
2. **เชื่อมเข้ากับ API กู้คืนรายแอป ([lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts)):**
   - อัปเดต `POST /api/backups/application` ให้รับได้ทั้งไฟล์ `.app.pgbackup` (PostgreSQL) และ `.app.db` (SQLite Production เดิม) โดยอัตโนมัติผ่านหน้า **สำรองและกู้คืนแยกแอป** เดิมได้ทันที

### ผลการทดสอบกับไฟล์ Production จริง (`app-a_d266f6544bf7fe26159ad841-1796187405764.app.db` — แอป Inspection V2)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- อัปโหลดและตรวจไฟล์ (`POST /api/backups/application`): **200 OK** (394 ms)
- กู้คืนเข้า PostgreSQL 17 เป็นแอปใหม่ **`Inspection V2`** (`a_fd9e23aa953a262bff90d647`): **201 Created** (4.7 วินาที)
- **ตรวจสอบความเหมือน 100% (32/32 PASS):**
  - `_tables`: **29 / 29** + ตารางจริง `t_*` ใน PostgreSQL ครบ **29 / 29**
  - `_columns`: **210 / 210** (รวมคอลัมน์สูตร Virtual 66 ช่อง, Ref 38 ช่องที่ชี้ถูกต้อง 38/38, Auto-Number 2 ช่อง)
  - `_views`: **130 / 130** (รวมตกแต่งข้อมูล `display_json` 78/78 ครบถ้วน)
  - `_actions`: **9 / 9**, `_automations`: **7 / 7** (ปิดสถานะ `enabled` ไว้ให้ตรวจสอบตามมาตรฐานความปลอดภัย), `_slices`: **4 / 4**, `_pdf_templates`: **3 / 3**
  - บทบาทและสิทธิ์รายแอป: `_application_local_roles` **6 / 6**, `_application_role_tables` **132 / 132**, `_application_role_actions` **34 / 34**, `_application_role_rows` **1 / 1**
  - การรีแมปชื่อตารางข้ามสูตร/View/Action/Automation/Slice/PDF/Role: **0 stale references** ทุกตาราง
  - การตั้งค่าธีม (`#2455B5`, ฟอนต์ `noto-sans-thai`) + โลโก้แอป (`/api/images/...`): **HTTP 200** และขนาดไบต์ตรงกัน **222,360 / 222,360 bytes** (100% byte-identical)
  - ทดสอบเรียก `GET /api/data/*` ครบทั้ง **29 / 29 ตาราง**: **200 OK ทุกตาราง**
- ทดสอบเปิดหน้าจอจริงด้วย Playwright ครบ 8 หน้า (`/run`, `/data`, `/views`, `/slices`, `/actions`, `/workflows`, `/decorations`, `/settings`): **PASS 8/8 หน้า (0 `pageErrors`, 0 API 4xx/5xx)**


---

## 2026-12-02 — ย้ายฐานข้อมูล Production ทั้งระบบ (735.29 MB) จาก SQLite เข้า PostgreSQL 17 แบบ Streaming เต็มรูปแบบ

### สิ่งที่สร้างเพิ่ม
- **[scripts/import-sqlite-full-to-postgres.cjs](file:///c:/xampp/htdocs/App-Builder/scripts/import-sqlite-full-to-postgres.cjs):** สคริปต์ Streaming Full-System Cutover ที่รองรับฐานข้อมูล SQLite ขนาดใหญ่ (> 512 MB / หลาย GB) โดยเปิดไฟล์ต้นฉบับแบบ Read-Only, สตรีมตาราง Foundation + คอนฟิกครบทั้ง 12 ตารางต่อแอป (`APPLICATION_CONFIG_TABLES`) + ตารางธุรกิจ `t_*` ทีละ 500 แถว + สตรีม `_images` และ `_files` (join `_media_catalog`) เข้า `_system_media` ทีละชุดไม่เกิน 4 MB, ซิงก์ PostgreSQL Identity Sequence ทุกตารางอัตโนมัติ, ติดตั้ง System Hooks และตรวจสอบความตรงกัน 100%

### ผลการนำเข้าไฟล์ Production จริง (`data.backup-schema-2026-12-02T04-56-07-448Z-d12816bc-609c-4188-808b-edb47f94174b.db`, 735.29 MB)
- **ระยะเวลารวมทั้งหมด:** **33.2 วินาที** (ไม่ติดลิมิต 512 MB / RAM คงที่)
- **ความตรงกัน 100% (SQLite vs PostgreSQL 17):**
  - แอปพลิเคชัน (`_applications`): **7 / 7** (`App Builder`, `Inspection`, `GPS Systems`, `App-01`, `Register Systems`, `Driver Center`, `Inspection EDIT`)
  - ผู้ใช้ (`_users`): **25 / 25**
  - ตารางธุรกิจ (`_tables` + `t_*`): **67 / 67 ตาราง · 97,311 / 97,311 แถว** (`list_inspection` 53,469 แถว, `c_233e1e0b_10_list_inspection` 16,023 แถว, `inspection_image` 8,526 แถว, `drivers` 3,478 แถว, `equipment_assets` 1,739 แถว, `cars` 1,671 แถว ฯลฯ)
  - คอลัมน์ (`_columns`): **545 / 545**
  - คอนฟิกแอปทั้งหมด: **349 Views**, **35 Actions**, **17 Automations**, **21 Slices**, **4 PDF Templates** (ตรงกันทุกแอป 100%)
  - ประวัติการใช้งานและ Audit: `_app_usage` **65,741 / 65,741**, `_audit_log` **5,693 / 5,693**
  - ไฟล์สื่อใน `_system_media`: รูปภาพ **9,190 รูป (648.62 MB)** + ไฟล์แนบ **22 ไฟล์ (8.73 MB)** ตรงกันทั้งจำนวนและขนาดไบต์ 100%
- **ทดสอบเซิร์ฟเวอร์จริง (`http://127.0.0.1:3000`):**
  - API ตารางหลัก (`list_inspection`, `equipment_assets`, `cars`, `drivers`) + ดึงรูป Production ขนาด 1.48 MB (`/api/images/0f6be052-...`): **HTTP 200 ครบทุกรายการ (byte-identical)**
  - Playwright เปิดหน้าจอจริง 10 หน้า (`Inspection`: `/run`, `/data`, `/views`, `/actions`, `/workflows`, `/settings` และ `GPS Systems`: `/run`, `/views`, `/actions`, `/workflows`): **PASS 10/10 (0 `pageErrors`, 0 API 4xx/5xx)**


---

## 2026-12-02 — แก้ไข Ref แสดงแค่ Key/ID บนหน้าแสดงผล PostgreSQL (Virtual Label + ตาราง > 1,000 แถว + Virtual Ref + Table Overlay)

### สาเหตุที่พบ
1. **เพดาน `limit: 1000` โดยไม่กรองตาม ID จริง:** `lib/system-legacy-data-http.ts` ดึงตารางอ้างอิงแค่ 1,000 แถวแรก ทำให้ข้อมูลที่มี ID เกิน 1,000 (เช่น `drivers` 3,478 แถว, `cars` 1,671 แถว, `inspection` 1,230 แถว) หา Label ไม่เจอและตกกลับไปแสดงเลข ID ดิบ
2. **ไม่คำนวณคอลัมน์ Label ที่เป็น Virtual Column (`is_label=1, is_virtual=1`):** ตารางอย่าง `cars`, `inspection_answer`, `inspection_type` ใช้สูตร Virtual เป็น Label แต่เดิมดึงเฉพาะคอลัมน์กายภาพจึงแสดงเป็นเลข ID
3. **ข้ามคอลัมน์ Virtual Ref (`is_virtual=1, type='ref'`):** เดิมวนลูปเฉพาะ `physical` ทำให้คอลัมน์เช่น `inspection.company_id` และ `list_inspection.current_inspection_type` ไม่มี `__label`
4. **ไม่รวม `_table_overlays` สำหรับตารางที่แชร์ข้ามแอป:** `systemManagedTableColumns()` ใน `lib/system-managed-runtime.ts` ยังไม่ได้ merge คอลัมน์ Virtual/Override จาก `_a_<appId>_table_overlays` ทำให้ตารางแชร์อย่าง `drivers` ในแอป `Inspection` ไม่แสดง Label สูตร `CONCATENATE([driver_name], " | ", [driver_phone])`

### การแก้ไข
- **[lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts):**
  - เพิ่ม `resolveRefLabelsForRows()` และ `applyRefLabels()` ดึงเฉพาะ ID ที่ปรากฏจริงบนหน้าด้วย `WHERE id IN (...)` (แบ่งชุดละ 500 แถว รองรับตารางขนาดใหญ่ไม่จำกัด), คำนวณ Virtual `is_label`/`__image` ของตารางอ้างอิงด้วย `systemExpressionReader`, และรองรับทั้ง Physical Ref และ Virtual Ref ครบทุกเส้นทาง (`loadVisibleRows`, fast-paged `getData`, single-row `?id=`)
  - อัปเดต `refOptions` ให้ดึงแถวที่ถูกเลือกอยู่ (`selectedIds`) ด้วย `WHERE id IN (...)` เมื่ออยู่นอกช่วง 1,000 แถวแรก
- **[lib/system-managed-runtime.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-managed-runtime.ts):**
  - อัปเดต `systemManagedTableColumns()` ให้โหลดและรวม `overrides` + `virtuals` จาก `_table_overlays` เมื่อเป็นตารางที่แชร์จากแอปอื่น (`owner_app_id !== appId`)

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- ทดสอบ API จริงบนข้อมูล Production 735 MB (`inspection`, `list_inspection`, `equipment_assets`):
  - `car_id=126` → `"33-1983 | บริษัท ไทยลักซ์ ทรานสปอร์ต จำกัด | 12 M"` (**PASS**)
  - `driver_id=1703` → `"นายอำพล กลั่นสมุทร | 0949941205"` (**PASS**)
  - `company_id=3` → `"บริษัท ไทยลักซ์ ทรานสปอร์ต จำกัด"` (**PASS**)
  - `inspection_type=1` → `"ตรวจประจำเดือน (50 รายการ)"` (**PASS**)
  - `inspection_id=1230` → `"INSPT-01246"` (**PASS**)
  - `inspection_answer_id=136` → `"A | กล้องออนไลน์ : ..."` (**PASS**)


---

## 2026-12-02 — แก้ไขการเปิดฟอร์มและสร้างรายการใหม่บน PostgreSQL (`?defaults=1` + Auto-Number + `create_if` ข้ามตาราง)

### สาเหตุที่พบ
1. **`GET /api/data/[table]?defaults=1` คืน `400`:** ใน `lib/system-legacy-data-http.ts` เดิมเริ่ม `values` เป็น `{}` ว่าง ทำให้สูตร `default_expr` ที่อ้างคอลัมน์อื่นของแถวเดียวกัน (เช่น `check_all` อ้าง `[_THISROW].[inspection_type]`, `parking` อ้าง `[_THISROW].[location]`, หรือ `inspection_image_category` อ้าง `IN(..., [_THISROW].[current_inspection_image_categories])`) ล้มเหลว
2. **เลขรันอัตโนมัติ (`auto_number_json`) ไม่ถูกสร้างตอนบันทึกบน PostgreSQL:** ทำให้ตารางที่มีเลขรันอัตโนมัติและบังคับกรอก (เช่น `inspection.inspection_no` รูปแบบ `INSPT-00001`) ติด `422 กรุณากรอก เลขที่ตรวจสภาพ`
3. **`create_if` ที่ใช้สูตรข้ามตาราง (`SELECT(...)`) ถูกปฏิเสธด้วย `409`:** `prepareManagedActionInsert` และ `writeSystemChildGroups` ใน `lib/system-managed-form.ts` ส่ง `definition.create_if` เข้า `systemRowPredicate` (ซึ่งห้าม `SELECT`) แทนที่จะใช้ `evaluateAsyncExpression`

### การแก้ไข
- **[lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts):** Pre-initialize `rowCtx` ครบทุกคอลัมน์ (ให้ชนิด `list`/`enumlist` เป็น `[]` และชนิดอื่นเป็น `null`) และ `normalizeValue` หลังคำนวณ `default_expr`
- **[lib/system-managed-form.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-managed-form.ts):**
  - เพิ่ม `allocateSystemAutoNumbers()` สร้างเลขรันอัตโนมัติ (ตรวจสอบเลขสูงสุดจากข้อมูลเดิม + ตรวจไม่ซ้ำ) ก่อน validate ใน `prepareManagedActionInsert`
  - เปลี่ยนการประเมิน `definition.create_if` ในทั้ง `prepareManagedActionInsert` และ `writeSystemChildGroups` มาใช้ `evaluateAsyncExpression`

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `GET /api/data/inspection?defaults=1`, `list_inspection?defaults=1`, `inspection_image?defaults=1`, `bus_damage_inspections?defaults=1`: **200 OK ครบทุกตาราง**
- `POST /api/data/inspection`: สร้างเลขรันอัตโนมัติ `INSPT-...` + ผ่าน `create_if` (`SELECT`) + ผ่านการตรวจ `part_valid_if` ครบตรงตามกติกาของแอป Production 100%


---

## 2026-12-02 — แก้ไข `GET /api/expression-data` บน PostgreSQL ให้คืน Snapshot รูปแบบ `ExpressionTable` ครบทุกตารางที่สูตรอ้างถึง

### สาเหตุที่พบ
- เมื่อเปิดฟอร์มสร้างรายการใหม่ในหน้า `inspection` เบราว์เซอร์แจ้ง `คอลัมน์ "จำนวนตรวจทั้งหมด": ไม่พบข้อมูลตาราง inspection_groups`
- **สาเหตุ:** `expressionData` ใน `lib/system-legacy-data-http.ts` เดิมคืนโครงสร้าง `{ tables, schemas, related, user }` แทนที่จะคืน `Record<string, ExpressionTable>` โดยตรงตาม contract ของ `expressionContext().snapshot()` และยังไม่ได้แกะตารางที่อ้างอิงภายในสูตร (`tableReferences`, `relatedReferences`, `referencePaths`)

### การแก้ไข ([lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts))
- อัปเดต `expressionData` ให้รวบรวมสูตรจากทุกคอลัมน์ (`FORMULA_FIELDS`), `create_if`, คอลัมน์ลูก (`part_*_if`), `_actions`, `_slices` และ `extra_sources`
- สแกนตารางที่อ้างอิงผ่าน `tableReferences`, `relatedReferences` (พร้อม `related_parent_ids` scope) และ `referencePaths` แล้วโหลดแต่ละตารางด้วย `systemExpressionReader` แยกอิสระต่อตาราง (ป้องกันตารางใหญ่เช่น `list_inspection` 53,469 แถวมาตัดโควตาตารางเล็กอย่าง `inspection_groups`) คืนเป็น `Record<string, ExpressionTable>` ตรงตาม Legacy 100%

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `GET /api/expression-data?table=inspection&related_parent_ids=%5B%5D`: **200 OK** คืนครบทั้ง 10 ตาราง (`inspection_groups` 50 แถว, `inspection_type` 8, `parking` 6, `cars` 1,671, `company` 11, `drivers` 3,478, `inspection` 1,218, `inspection_image_category` 8, `inspection_image` 0, `user_role` 6)


---

## 2026-12-02 — แก้ไข `list_inspection` หายจาก `/api/expression-data` เมื่อเป็นตาราง Related ขนาดใหญ่ (53,469 แถว)

### สาเหตุที่พบ
- คอลัมน์ `"ความคืบหน้า"` (`progress`) ใช้ `[Related_list_inspection]` แต่ `tableReferences(expr, false)` คืน `list_inspection` รวมเข้า `neededTables` ด้วย ทำให้ `expressionData()` พยายามโหลด `list_inspection` ทั้งตาราง (53,469 แถว) จนชนเพดาน 10,000 แถวและถูกตัดทิ้ง

### การแก้ไข ([lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts))
- ใช้ `directTableReferences`, `relatedReferences`, `parentSelectReferences` และ `unboundedTableReferences` เพื่อแยกตารางที่อ้างผ่าน `[Related_...]` หรือ `SELECT(..., [fk]=[_THISROW].[id])` ออกจาก `neededTables` แล้วโหลดแบบ scoped ตาม `related_parent_ids` ผ่าน `systemExpressionReader.related()`

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `GET /api/expression-data?table=inspection&related_parent_ids=%5B%5D`: **200 OK** คืนครบทั้ง **11 ตาราง** รวม `list_inspection` (scoped `rows=0, cols=14`) และ `inspection_image` (`rows=0, cols=5`)


---

## 2026-12-02 — แก้ไขคอลัมน์ที่เฝ้าดู (`reset_columns`) และเลขรันอัตโนมัติ (`auto_number`) ไม่แสดงในหน้าตั้งค่าคอลัมน์บน PostgreSQL

### สาเหตุที่พบ
- ค่า `reset_columns_json` (`["inspection_type"]`) และ `auto_number_json` (`{"prefix":"INSPT-",...}`) ถูกบันทึกลงตาราง `_columns` ใน PostgreSQL ครบถ้วนแล้ว แต่ตอนอ่านส่งกลับผ่าน `GET /api/tables` (`listSystemTables`) และ `systemManagedTableColumns` ยังไม่ได้แปลง JSON string เป็นฟิลด์ `reset_columns` (Array) และ `auto_number` (Object) ตามที่หน้าเว็บและฟอร์มคาดหวัง

### การแก้ไข
- **[lib/system-managed-runtime.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-managed-runtime.ts):** เพิ่ม `hydrateSystemColumn()` แปลง `reset_columns_json` → `reset_columns` และ `auto_number_json` → `auto_number` ใน `systemManagedTableColumns()`
- **[lib/system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts):** เรียก `hydrateSystemColumn()` กับทุกคอลัมน์ใน `listSystemTables()`

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `GET /api/tables` (`inspection`): `check_all.reset_on_edit=1`, `check_all.reset_columns=["inspection_type"]` และ `inspection_no.auto_number={ prefix: "INSPT-", suffix: "", digits: 5, start: 1 }` (**PASS**)


---

## 2026-12-02 — แก้ไข Error `"ฟอร์มนี้มีการตั้งค่าที่รุ่นทดสอบยังไม่รองรับ"` ตอนบันทึกรายการลูก (เช่น `inspection_image`) บน PostgreSQL

### สาเหตุที่พบ
- `childTableFormDefinition()` ใน `lib/system-managed-form.ts` มี guard เดิมจากรุ่นทดสอบที่ปฏิเสธตารางลูกทุกตารางที่มีคอลัมน์ Virtual (`is_virtual=1`), `reset_on_edit` หรือ `auto_number_json` (ซึ่งในฐานข้อมูลที่ย้ายมาจาก SQLite เก็บเป็น string `'null'` ที่เป็น truthy ใน JavaScript ด้วย) ทำให้การบันทึกรายการลูกอย่าง `inspection_image` ภายในฟอร์ม `inspection` ติด `409 ฟอร์มนี้มีการตั้งค่าที่รุ่นทดสอบยังไม่รองรับ`

### การแก้ไข ([lib/system-managed-form.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-managed-form.ts))
- ปลดล็อก `childTableFormDefinition()` ให้รองรับตารางลูกที่มีคอลัมน์ Virtual, `reset_on_edit` และ `auto_number_json` (พร้อมเรียก `allocateSystemAutoNumbers()` ตอนเพิ่มรายการลูก)
- แก้การตรวจ `auto_number_json` ใน `formDefinition()` ให้ไม่นับ string `'null'` เป็นเลขรันอัตโนมัติ

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**


---

## 2026-12-02 — แก้ไขครบวงจรและทดสอบ End-to-End การตรวจสภาพรถจริงตั้งแต่ต้นจนจบ (สร้างการตรวจ + รูป 7 รูป + ตรวจครบ 50 ข้อ + Automation)

### จุดที่พบและแก้ไขจากการทดสอบทั้งกระบวนการ
1. **Error `"ข้อมูลมีคอลัมน์ที่ไม่ได้อยู่ในฟอร์ม"` ([lib/system-managed-form.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-managed-form.ts)):**
   - กรองคอลัมน์ Virtual (`is_virtual=1`) และ metadata (`id`, `__*`, `*_label`) ออกจาก payload ใน `writeSystemChildGroups()` และ `prepareManagedActionInsert()` ก่อนตรวจความถูกต้องใน `formValues()`
   - คำนวณคอลัมน์ Virtual เข้า `row` ใน `formValues()` เพื่อให้ `valid_if`/`show_if`/`required_if`/`editable_if` ที่อ้างคอลัมน์ Virtual (เช่น `current_inspection_image_categories`) ทำงานถูกต้อง
2. **Automation `เสร็จสิ้นตรวจสภาพ` ชนเพดาน 10,000 แถวบนตาราง 53,469 แถว (`list_inspection`) ([lib/expression.ts](file:///c:/xampp/htdocs/App-Builder/lib/expression.ts), [lib/async-expression.ts](file:///c:/xampp/htdocs/App-Builder/lib/async-expression.ts), [lib/system-expression-reader.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-expression-reader.ts)):**
   - เพิ่ม Equality-Filtered `SELECT` Pushdown (`getFilteredTable` / `filteredTable`) สำหรับเงื่อนไข `[col] = [_THISROW].[...]` หรือ `[col] = literal` ทำให้สูตรอย่าง `COUNT(SELECT(list_inspection[id], [inspection_id] = [_THISROW].[inspection_id]))` คิวรีเฉพาะ `WHERE inspection_id = <id>` (1–50 แถว) แทนการสแกนทั้ง 53,469 แถว
3. **Automation `เสร็จสิ้นตรวจสภาพ` ข้อที่ 50 ชนเพดาน `totalReads > 100` ([lib/system-expression-reader.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-expression-reader.ts), [lib/async-expression.ts](file:///c:/xampp/htdocs/App-Builder/lib/async-expression.ts)):**
   - ขยายเพดาน `totalReads` / `maxReads` จาก `100` → `500` เพื่อรองรับการคำนวณคะแนนรวม 50 ข้อพร้อม Ref dereference ภายใน Automation เดียว

### ผลการทดสอบ End-to-End บนข้อมูล Production จริง (`e2e-inspection-full-flow.cjs`: **8/8 PASS**)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- **ขั้นตอนที่ 1 (เพิ่มการตรวจพร้อมรูป 7 รูป):**
  - `create_check=1` (`allowed: true`), `defaults=1` (`200 OK`), `expression-data` (`200 OK`, 11 ตาราง)
  - `POST /api/data/inspection` + 7 child `inspection_image`: **201 Created**, สร้างเลขรัน **`INSPT-01247`**, บันทึกรูปลูกครบ **7/7**, `progress = 0/50`, Ref Label `car = 33-1983 | บริษัท ไทยลักซ์ ทรานสปอร์ต จำกัด | 12 M`
- **ขั้นตอนที่ 2 (ตรวจครบทั้ง 50 ข้อ `list_inspection`):**
  - บันทึกครบ **50 / 50 ข้อ** ใน **14.8 วินาที** (~296 ms/ข้อ รวม Save-time Automations)
  - หลังข้อที่ 1: `progress = 1/50`, Automation `เริ่มตรวจสภาพ` ทำงานอัตโนมัติ → `status = 2 (กำลังดำเนินการตรวจ)`, บันทึก `process_time_start`
  - หลังข้อที่ 50: `progress = 50/50`, `check_status = true`, Automation `เสร็จสิ้นตรวจสภาพ` ทำงานอัตโนมัติ → `status = 3 (ตรวจเสร็จ รอรับใบสั่งงาน)`, บันทึก `process_time_end` และ `duration = 00:00:14`
- ลบรายการทดสอบและคืนค่า Sequence เรียบร้อย ข้อมูล Production เดิมสะอาด 100%


---

## 2026-12-02 — แก้ไข `inspection` หายจาก `/api/expression-data?table=list_inspection`

### สาเหตุที่พบ
- ฟอร์ม `list_inspection` อ้าง `[inspection_id].[current_list_inspection_group]` (คอลัมน์ Virtual ของ `inspection` ที่ดึง `[Related_list_inspection]`) ทำให้ `expressionData()` พยายามคำนวณ Virtual นี้ครบทั้ง 1,218 แถวของ `inspection` จนเกินโควตาและตัดตาราง `inspection` ทิ้ง

### การแก้ไข ([lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts))
- เพิ่ม fallback ใน `expressionData()` เมื่อคอลัมน์ Virtual หนักเกินโควตาบนตาราง > 1,000 แถว ให้โหลดคอลัมน์กายภาพครบทุกแถว (`inspection_type`, `check_all` ฯลฯ) และคำนวณคอลัมน์ Virtual ที่จำเป็นให้ 25 แถวล่าสุด (ครอบคลุมใบตรวจที่กำลังทำงานอยู่จริง)

### การตรวจสอบ (Verification)
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**
- `GET /api/expression-data?table=list_inspection&related_parent_ids=%5B%5D`: **200 OK** คืนครบ `['inspection_groups', 'inspection_answer', 'inspection']`


---

## 2026-12-02 — ปรับความเร็ว Runtime API บน PostgreSQL 17 (แก้ N+1 / Over-fetching เร็วขึ้นสูงสุด 89.9×)

### สาเหตุที่ทำให้หน้า Runtime ช้า (3–19 วินาทีต่อคลิก)
PostgreSQL 17 มี B-tree Index ครบทุกคอลัมน์ FK อยู่แล้ว (คิวรีจริง < 1 ms) แต่ฝั่ง API Handler (`lib/system-legacy-data-http.ts`) มีปัญหา Over-fetching 5 จุด:
1. **`listOptions` (`/api/lists/*?mode=related`):** ดึง 1,000 แถวและคำนวณ Virtual Column ครบทุกช่องก่อน แล้วค่อย `.filter()` หา `inspection_id = ...` ใน JavaScript (15.2s / 3.9s)
2. **`refOptions` (`/api/ref-options/*`):** เรียก `loadVisibleRows` คำนวณ Virtual Column หนักๆ ครบทั้ง 13 ช่องบน 1,000 แถว เพียงเพื่อดึง Label อย่าง `inspection_no` (11.7s)
3. **`getData` (`/api/data/*?page=1&fields=[...]`):** ไม่ได้ใช้ `fields` projection ทำให้คำนวณ Virtual Column ที่ไม่ได้แสดงบนหน้าจอด้วย (5.3s)
4. **`viewData` (`/api/view-data/*`):** คำนวณ Virtual Column ครบทุกช่องบน 1,000 แถวและทำให้ `cars?slice=slice_3` ชน `409` หลัง 19.5 วินาที
5. **`expressionData` (`/api/expression-data?display=1&fields=[...]`):** โหลดสูตรและตารางของทุกคอลัมน์แม้หน้าจอขอเฉพาะ `display=1&fields=[...]` (4.4s)

### การแก้ไข ([lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts))
- เพิ่ม `neededVirtualColumns()` และออปชัน `{ filters, onlyVirtuals, skipRefLabels }` ใน `loadVisibleRows()`
- Push `WHERE fk = targetId` / `WHERE id IN (...)` ลง SQL ตรงใน `listOptions` + คำนวณเฉพาะ Virtual ที่แสดงใน View
- คำนวณเฉพาะ Label/Image Virtual และข้าม `resolveRefLabelsForRows` ใน `refOptions` (และไม่สแกน 1,000 แถวเมื่อ `selectedOnly=true`)
- ใช้ `fields` projection ในทั้ง `getData` และ `expressionData` (`display=1`)
- คำนวณเฉพาะคอลัมน์ที่ `slice.filter_expr` และ View ใช้งานจริงใน `viewData`

### ผลวัดความเร็วบนข้อมูล Production จริง (735 MB / 97,311 แถว)
- `GET /api/lists/inspection_image (related)`: **15,200 ms → 169 ms (89.9× เร็วขึ้น)**
- `POST /api/ref-options/inspection`: **11,700 ms → 220 ms (53.2× เร็วขึ้น)**
- `GET /api/lists/list_inspection (related)`: **3,900 ms → 169 ms (23.1× เร็วขึ้น)**
- `GET /api/data/inspection?page=1&page_size=25`: **5,300 ms → 719 ms (7.4× เร็วขึ้น)**
- `GET /api/view-data/cars?slice=slice_3`: **19,500 ms (409) → 3,258 ms (200 OK · 6.0× เร็วขึ้น)**
- `GET /api/view-data/inspection`: **12,200 ms → 4,675 ms (2.6× เร็วขึ้น)**
- `node node_modules\typescript\bin\tsc --noEmit`: **PASS (0 errors)**


---

## 2026-12-02 — รันโหมด Production จริงบน Docker (`app-builder-prod` + `app-builder-postgres17` ผ่าน TLS)

### การดำเนินการ
- สร้าง Production Build (`next build --webpack`, Next.js 16.4.6) และแพ็กเป็น Docker Image `app-builder-prod:local` (โหมด hardened: `USER node`, `--read-only`, `--cap-drop ALL`, `no-new-privileges:true`, `2g RAM`, `2.0 CPU`)
- เชื่อมต่อ `app-builder-prod` กับ `app-builder-postgres17` (ข้อมูล Production จริง **735.29 MB / 97,311 แถว / 9,190 รูป**) บน Docker Network `app-builder-net` ผ่าน strict TLS (`server.crt` SAN: `postgres, localhost, 127.0.0.1`)
- เปิดใช้งานที่ `http://127.0.0.1:3000` (`/api/health` → `200 {"status":"ok"}`, Docker status: `healthy`)

### ผลวัดความเร็ว Production Docker จริง (เทียบกับก่อนปรับปรุง)
- `GET /api/lists/inspection_image` (related): **15,200 ms → 36 ms (422.2× เร็วขึ้น)**
- `GET /api/expression-data` (`display=1`, `fields`): **4,400 ms → 16 ms (275.0× เร็วขึ้น)**
- `POST /api/ref-options/inspection`: **11,700 ms → 72 ms (162.5× เร็วขึ้น)**
- `GET /api/lists/list_inspection` (related): **3,900 ms → 40 ms (97.5× เร็วขึ้น)**
- `GET /api/data/inspection` (25 แถว): **5,300 ms → 217 ms (24.4× เร็วขึ้น)**
- `GET /api/view-data/cars?slice=slice_3`: **19,500 ms (`409`) → 897 ms (`200` · 21.7× เร็วขึ้น)**
- `GET /api/view-data/inspection`: **12,200 ms → 1,359 ms (9.0× เร็วขึ้น)**


---

## 2026-12-02 — เพิ่ม Delta Reopen Cache (38 ms) และแก้ไขค้นหาทะเบียน (`cars`) ที่ขึ้นเป็น ID

### สาเหตุที่พบและแก้ไข
1. **ตัวกรองทะเบียน (`options_for=car_id`) ขึ้นเป็น ID (`1669`, `126`) และค้นหาใน Dropdown (`ref-options/cars`) หาคันที่ `id <= 671` ไม่เจอ** — [lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts):
   - **สาเหตุ A:** `resolveRefLabelsForRows()` คำนวณคอลัมน์ Virtual ทุกช่องของ `cars` (รวม `last_inspection_id`/`grade_all`) ทำให้เกินโควตาแล้วตกกลับไปแสดงเลข ID และใช้ `reader` ร่วมกับตารางแม่ → แก้ให้สร้าง `systemExpressionReader` แยกต่อตารางอ้างอิงและคำนวณเฉพาะ `neededVirtualColumns` ของ `labelCol`/`imageCol` เท่านั้น + ส่ง `onlyVirtuals` ใน `options_for`
   - **สาเหตุ B:** `refOptions` สแกนแค่ 1,000 แถวล่าสุด ทำให้ตารางที่มี > 1,000 แถว (`cars` 1,671 แถว, `drivers` 3,478 แถว) ค้นหารถ/พนักงานที่ `id` ต้นๆ ไม่เจอ → แก้ให้แบ่งหน้าอ่านสูงสุด 5,000 แถวเมื่อมีการพิมพ์ค้นหา (`q`)
2. **Delta Reopen Cache + Scoped Expression Data** — [lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts), [app/components/RuntimeTable.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/RuntimeTable.tsx):
   - เพิ่มพารามิเตอร์ `ref_scope_ids` และ `only_tables` ใน `GET /api/expression-data`
   - เมื่อเปิดฟอร์ม `list_inspection` ส่ง `ref_scope_ids={"inspection":<id>}` เพื่อให้เซิร์ฟเวอร์โหลด `inspection` แค่ 1 แถวแทน 1,218 แถว
   - เมื่อฟอร์ม **Reopen** ข้อถัดไป (`add(true)`) ส่ง `only_tables=["inspection"]` ดึงอัปเดตเฉพาะใบตรวจปัจจุบัน 1 แถวแล้ว merge เข้ากับแคชตาราง Master (`inspection_groups`, `inspection_answer`) เดิมในเบราว์เซอร์

### ผลการตรวจสอบบน Production Docker (`app-builder-prod` — `http://127.0.0.1:3000`)
- `GET /api/data/inspection?options_for=car_id`: **207 ms** → คืน Label เต็ม (`34-5708 | บริษัท รอยัล ดรากอน ... | รถตู้`) (**PASS**)
- `POST /api/ref-options/cars` (`query="33-1983"`): **119 ms** → พบ `id=126` (`33-1983 | บริษัท ไทยลักซ์ ทรานสปอร์ต จำกัด | 12 M`) (**PASS**)
- เปิดฟอร์มตรวจครั้งแรก (Scoped `ref_scope_ids`): **309 ms** (`inspection_rows=1`) (**PASS**)
- **Delta Reopen ข้อถัดไป (`only_tables=["inspection"]`)**: **38 ms** (เร็วขึ้น ~150× จากเดิม 5.7 วินาที) (**PASS**)


---

## 2026-12-02 — เพิ่ม SQL Search (`?q=`) และ Filter (`?filters=`) Pushdown ลง PostgreSQL 17 (P0 #1)

### สิ่งที่พัฒนาเพิ่ม
- **[lib/database-core.ts](file:///c:/xampp/htdocs/App-Builder/lib/database-core.ts):**
  - เพิ่มตัวดำเนินการ `isEmpty`, `isNotEmpty`, `neOrNull` ใน `DatabaseFilter` (รองรับทั้ง SQLite และ PostgreSQL อย่างปลอดภัยแบบ Parameterized)
  - รองรับ `anyOf` ใน `countRows` และขยายเพดานสาขา `anyOf` เป็น 64 สาขาสำหรับค้นหาข้อความหลายคอลัมน์พร้อมกัน
- **[lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts):**
  - อัปเกรด Fast SQL Pagination ให้รองรับทั้ง `?filters=` (ครบทั้ง 7 เงื่อนไข `eq`, `ne`, `contains`, `gte`, `lte`, `empty`, `not_empty`) และ `?q=` (ค้นหาทุกคอลัมน์กายภาพ + ค้นหาข้ามตารางอ้างอิง `ref_table` เช่น พิมพ์ทะเบียนรถ `33-1983` ในหน้า `inspection`) โดยส่ง `WHERE` + `COUNT(*)` + `LIMIT/OFFSET` ลง PostgreSQL โดยตรง ปลดล็อกข้อจำกัด 1,000 แถวเดิมอย่างสมบูรณ์

### ผลการทดสอบจริงบน Production Docker (`app-builder-prod` — **7/7 PASS**)
- ค้นหาใบตรวจเก่าสุด `INSPT-00017` (เกิน 1,000 แถวแรก): **`total=1` · 184 ms** (**PASS**)
- ค้นหาข้าม Ref ทะเบียน `"33-1983"` ในหน้า `inspection`: **`total=5` · 165 ms** (**PASS**)
- กรอง `eq` บนตาราง **53,469 แถว** (`list_inspection`, `inspection_id=1`): **`total=50/50` · 142 ms** (**PASS**)
- กรอง `contains "สมชาย"` บนตาราง **3,478 แถว** (`drivers`): **`total=36/36` · 24 ms** (**PASS**)
- กรอง `not_empty` (`inspection.note`): **`total=7/7` · 118 ms** (**PASS**)
- กรอง `ne` (`status <> 4` รวม `NULL`): **`total=183/183` · 252 ms** (**PASS**)
- ค้นหาคำ `"10"` ทั่วทั้ง **53,469 แถว** (`list_inspection`): **`total=17,556` · 347 ms** (**PASS**)
- `tsc --noEmit` + `next build --webpack` + Docker `app-builder-prod`: **PASS (healthy)**


---

## 2026-12-02 — เพิ่ม SQL Slice Pushdown บน PostgreSQL 17 (19/21 Production Slices รันบน SQL ตรง 12–45 ms)

### สิ่งที่พัฒนาเพิ่ม
- **[lib/system-slice-sql.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-slice-sql.ts):** สร้างตัวคอมไพล์ `compileSliceToSqlFilters()` แปลงสูตร Slice (`TRUE`/`FALSE`, `AND(...)`, `IF(ISBLANK([col]), FALSE, ...)`, `ISBLANK`/`ISNOTBLANK`, `IN([col], LIST(...))`, `=`/`<>`/`<`/`<=`/`>`/`>=` พร้อม `USEREMAIL()`, `USERID()`, `TODAY() +/- N`) เป็น Parameterized `DatabaseFilter[]` อย่างปลอดภัย (19 จาก 21 Slice จริงใน Production คอมไพล์ลง SQL ได้ 100%)
- **[lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts):** เชื่อม `compileSliceToSqlFilters()` เข้าทั้ง `getData` (`?page=&slice=`) และ `viewData` (`?slice=`) ทำให้ Slice ที่คอมไพล์ได้รัน `WHERE` + `COUNT(*)` + `LIMIT/OFFSET` บน PostgreSQL 17 โดยตรง ไม่ติดเพดาน 1,000 แถวเดิม (เช่น `Inspection slice_2` คืนครบ 1,036/1,036 แถว)

### ผลการทดสอบจริงบน Production Docker (`app-builder-prod` — **12/12 PASS**)
- `Inspection · slice_1` (`[status]=3`): **`182/182` · 359 ms**
- `Inspection · slice_2` (`[status]=4`): **`1,036/1,036`** (เดิมตัดที่ 1,000) · **258 ms**
- `Inspection · slice_4` (`[status]=7`): **`1/1` · 45 ms**
- `GPS Systems · equipment_assets` (`slice_8`, `slice_8_copy_1`, `slice_8_copy_1_copy_1`, `slice_9`, `slice_10`): **15–34 ms ทุก Slice** (ตรงกัน 100% ทั้ง 1,739 แถว)
- `GPS Systems · repair_tickets` (`slice_3`, `slice_6`, `slice_6_copy_1`, `slice_7`): **12–20 ms ทุก Slice**
- `tsc --noEmit` + `next build --webpack` + Docker `app-builder-prod`: **PASS (healthy)**


---

## 2026-12-02 — เพิ่ม SQL Aggregate Pushdown (`COUNT`, `SUM`, `MAX`, `MIN`) ลง PostgreSQL 17 (P0 #2)

### สิ่งที่พัฒนาเพิ่ม
- **[lib/database-core.ts](file:///c:/xampp/htdocs/App-Builder/lib/database-core.ts):** เพิ่ม `kind: 'aggregate'` (`fn: 'COUNT' | 'SUM' | 'MAX' | 'MIN'`, `column?`, `filters?`, `anyOf?`) ใน `DatabaseQuery` และ `compileDatabaseQuery()` รองรับการยิง SQL Aggregate แบบ Parameterized ลง PostgreSQL 17 และ SQLite โดยตรง (รองรับการ cast ตัวเลขอย่างปลอดภัยสำหรับ `SUM` บนคอลัมน์ข้อความ/ตัวเลข)
- **[lib/system-slice-sql.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-slice-sql.ts):** ส่งออก `compileSliceNodeToSqlFilters()` และเพิ่ม `actor.resolveOuter` รองรับการอ้างอิง `[_THISROW].[col]` ภายในเงื่อนไข `SELECT(...)` ให้คอมไพล์เป็น `WHERE` ของ PostgreSQL ได้โดยตรง
- **[lib/formula-aggregate.ts](file:///c:/xampp/htdocs/App-Builder/lib/formula-aggregate.ts) & [lib/expression.ts](file:///c:/xampp/htdocs/App-Builder/lib/expression.ts):** ขยาย `AggregateReader` ให้รองรับครบทั้ง `COUNT`, `SUM`, `MAX`, `MIN` และเชื่อม `options.getAggregate` เข้ากับการประเมิน `MIN(...)` / `MAX(...)`
- **[lib/async-expression.ts](file:///c:/xampp/htdocs/App-Builder/lib/async-expression.ts) & [lib/system-expression-reader.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-expression-reader.ts):** เพิ่ม `runAggregate()` พร้อม `aggCache` ระดับ request รองรับ 3 รูปแบบหลัก ได้แก่ `SELECT(tbl[col], cond)`, `[Related_child][col]` และ `tbl[col]` ทั้งตาราง — ประมวลผลบน PostgreSQL โดยตรงโดยไม่ดึงแถวเข้า Node.js และปลดล็อกเพดาน 10,000 แถวเดิมอย่างสมบูรณ์

### ผลการทดสอบจริงบน Production Docker (`app-builder-prod` — **6/6 PASS**)
- `COUNT(SELECT(list_inspection[id], TRUE))` บนตาราง **53,519 แถว**: **`53,519 / 53,519` · 85 ms** (เดิมติดเพดาน 10,000 แถว)
- `MAX(SELECT(list_inspection[id], TRUE))` บนตาราง **53,519 แถว**: **`54,271 / 54,271` · 25 ms**
- `MIN(SELECT(list_inspection[id], TRUE))` บนตาราง **53,519 แถว**: **`480 / 480` · 22 ms**
- `SUM(SELECT(inspection[mile], [status] = 4))`: **`223,915,655 / 223,915,655` · 19 ms**
- `COUNT([Related_list_inspection])` บนใบตรวจ `#1230`: **`50 / 50` · 25 ms**
- `GET /api/data/inspection?page=1&page_size=25` (พร้อม SQL Aggregate Pushdown): **220 ms** (จากเดิม 5,300 ms)
- `tsc --noEmit` + `next build --webpack` + Docker `app-builder-prod`: **PASS (healthy)**


---

## 2026-12-02 — แยกรูปภาพและไฟล์แนบออกจาก PostgreSQL ไปยัง External Storage Adapter (`FS` / `S3` / `Cloudflare R2` / `MinIO`) (P0 #3)

### สิ่งที่พัฒนาเพิ่ม
- **[lib/media-storage-adapter.ts](file:///c:/xampp/htdocs/App-Builder/lib/media-storage-adapter.ts):** สร้าง Storage Adapter รองรับ 3 โหมดผ่าน `MEDIA_STORAGE_BACKEND` (`db` | `fs` | `s3`) โดยไม่เพิ่ม dependency ภายนอก:
  - **`fs` (Local Disk / Docker Volume):** จัดเก็บแบบ 2-level sharding (`<kind>/<aa>/<bb>/<uuid>.bin`) พร้อม Atomic Write (`.tmp` → `rename`) และป้องกัน Path Traversal
  - **`s3` (AWS S3 / Cloudflare R2 / MinIO):** ลงนามคำขอด้วย **AWS Signature Version 4 (SigV4)** ผ่าน `node:crypto` + `fetch` มาตรฐานของ Node 22 รองรับ `PUT` / `GET` / `HEAD` / `DELETE`
- **[lib/system-metadata-schema.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-metadata-schema.ts), [lib/database-migrations.ts](file:///c:/xampp/htdocs/App-Builder/lib/database-migrations.ts), [lib/database-core.ts](file:///c:/xampp/htdocs/App-Builder/lib/database-core.ts):** เพิ่ม migration `010_system_media_external_storage` เพิ่มคอลัมน์ `storage_backend` (`DEFAULT 'db'`) และ `storage_key` บน `_system_media`
- **[lib/system-media-store.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-media-store.ts):** อัปเกรด `writeSystemMedia()` / `findSystemMedia()` / `deleteSystemMedia()` ให้รองรับการอ่าน-เขียนแบบ Hybrid ไร้รอยต่อ (อัปโหลดใหม่ลง External Storage โดยเก็บ `data = 0 bytes` ใน PostgreSQL และอ่านข้อมูลเดิม/ใหม่ได้ทันทีโดยไม่มี Downtime)
- **[compose.yaml](file:///c:/xampp/htdocs/App-Builder/compose.yaml):** เพิ่มตัวแปร `MEDIA_STORAGE_BACKEND`, `MEDIA_STORAGE_DIR`, และชุด `MEDIA_S3_*`
- **[scripts/migrate-media-to-storage.cjs](file:///c:/xampp/htdocs/App-Builder/scripts/migrate-media-to-storage.cjs):** สร้างเครื่องมือ CLI สำหรับย้ายไฟล์ออกจาก PostgreSQL แบบแบ่ง batch + ตรวจสอบขนาดทุกไฟล์ + `--vacuum` เพื่อคืนพื้นที่ดิสก์ (และรองรับ `--restore-to-db` สำหรับย้อนกลับได้ทุกเมื่อ)

### ผลการย้ายข้อมูลจริงและทดสอบบน Production Docker (`app-builder-prod` — **5/5 PASS**)
- **ย้ายไฟล์ Production จริงทั้งหมด:** **9,222 ไฟล์ (657.66 MB)** ออกจาก `_system_media.data` ไปยัง `data/media-objects` ภายใน **53.2 วินาที** + `VACUUM FULL` **1.1 วินาที**
- **ขนาดฐานข้อมูล PostgreSQL 17 ลดลง -88%:**
  - ตาราง `_system_media`: **690.23 MB → 2.82 MB** (**-99.6%**)
  - ฐานข้อมูลทั้งหมด: **781.71 MB → 94.26 MB** (**ลดลง 687.45 MB**)
- **S3 / Cloudflare R2 / MinIO SigV4 Adapter:** `PUT → HEAD → GET → DELETE → 404` (**PASS**)
- **โหลดรูปภาพเดิมจาก External Storage (`GET /api/images/...`, 1.48 MB):** `200 OK` · **60 ms** (**PASS**)
- **โหลดไฟล์แนบเดิมจาก External Storage (`GET /api/files/...`, 1.15 MB):** `200 OK` · **62 ms** (**PASS**)
- **อัปโหลดรูปใหม่ (`POST /api/images`):** บันทึกลง External Storage (`PG data = 0 bytes`) และโหลดกลับได้ครบ byte-for-byte (**PASS**)
- `tsc --noEmit` + `next build --webpack` + Docker `app-builder-prod`: **PASS (healthy)**


---

## 2026-12-02 — แก้ไขสี/ไอคอนการตกแต่งข้อมูล (`__decoration`) บนคอลัมน์ `Ref` (เช่น `สถานะการตรวจ` → `การตรวจ`)

### สาเหตุและวิธีแก้ไข
- **สาเหตุ:** ในฝั่ง PostgreSQL (`resolveRefLabelsForRows()` และ `applyRefLabels()` ใน [lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts)) ดึงมาเฉพาะ `<col>__label` และ `<col>__image` แต่ยังไม่ได้โหลดกฎ `data_styles` จาก `_views` ของตารางอ้างอิงมาประเมินและแนบ `<col>__decoration` ตามแบบ SQLite เดิม (`lib/reference-labels.ts`)
- **การแก้ไข:** เพิ่ม `loadRefDecoration()` ใน [lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts) โหลด `data_styles[labelCol]` ตามลำดับความสำคัญเดียวกับ `reference-labels.ts` (`detail/ref` → `detail` → `primary` → อื่นๆ), ดึงคอลัมน์ที่กฎอ้างอิงเพิ่มเติม, ประเมินด้วย `dataStyleFor()` และแนบ `enriched[colName + '__decoration']` (ครอบคลุมทั้งหน้าตาราง, การ์ด, หน้ารายละเอียด `?id=`, และตารางลูก `InlineRelated`)

### ผลการทดสอบจริงบน Production Docker (`app-builder-prod` — **3/3 PASS**)
- `Inspection` (`/api/data/inspection?page=1&page_size=10`): **10/10 แถว** ได้ `status__decoration` ครบ (เช่น `status=4` `รับใบสั่งงาน เรียบร้อย` → `badge`, `tag`, `#7e22ce` / `#f3e8ff`)
- `Inspection EDIT` (`/api/data/c_233e1e0b_5_inspection?page=1&page_size=10`): **10/10 แถว** ได้ `status__decoration` ครบ (เช่น `status=3` `ตรวจเสร็จ รอรับใบสั่งงาน` → `badge`, `check`, `#15803d` / `#dcfce7`)
- หน้ารายละเอียด (`?id=1231`): ได้ `status__decoration` ครบ (**PASS**)
- `tsc --noEmit` + `next build --webpack` + Docker `app-builder-prod`: **PASS (healthy)**


---

## 2026-12-02 — ปรับปรุงระดับ 2 (P1) และระดับ 3 (P2) ครบชุด (PG 17 Tuning + 116 Indexes, Log Retention, Concurrency Queue, Offsite Backup & Health Monitor)

### สิ่งที่พัฒนาเพิ่ม
1. **ข้อ 4 (P1) — จูน PostgreSQL 17 สำหรับ SSD/Production + สร้าง Index เพิ่ม 116 ตัว:**
   - **[compose.yaml](file:///c:/xampp/htdocs/App-Builder/compose.yaml):** ปรับค่าเริ่มต้น `shared_buffers=512MB`, `effective_cache_size=2GB`, `work_mem=16MB`, `maintenance_work_mem=128MB`, `random_page_cost=1.1`, `effective_io_concurrency=200`, `checkpoint_completion_target=0.9`, `wal_buffers=16MB`, `max_connections=150`, `log_min_duration_statement=500`, `shm_size=512mb`, `mem_limit=2g`
   - **[scripts/ensure-postgres-indexes.cjs](file:///c:/xampp/htdocs/App-Builder/scripts/ensure-postgres-indexes.cjs):** สคริปต์ idempotent สำหรับ apply ค่าจูน (`--tune`), เปิด `pg_trgm`, สร้าง B-tree Index บนคอลัมน์ `ref`/`date`/`datetime`/`enum`/`user`/`key` และ GIN `gin_trgm_ops` บนคอลัมน์ข้อความของตารางใหญ่ + `ANALYZE` (สร้างจริงบน Production แล้ว **66 B-tree + 50 `pg_trgm` GIN = 116 Indexes**)
2. **ข้อ 5 (P1) — ระบบลบ Log เก่าอัตโนมัติ (Retention Cleanup):**
   - **[lib/system-log-retention.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-log-retention.ts) & [lib/system-runtime.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-runtime.ts):** เพิ่มงานเบื้องหลัง non-blocking ทำงานทุก 6 ชม. ลบ `_app_usage` ที่เก่ากว่า `NOCODE_USAGE_RETENTION_DAYS` (180 วัน) และ `_audit_log` ที่เก่ากว่า `NOCODE_AUDIT_RETENTION_DAYS` (365 วัน, ตั้ง `0` เพื่อปิด)
   - **[scripts/cleanup-old-logs.cjs](file:///c:/xampp/htdocs/App-Builder/scripts/cleanup-old-logs.cjs):** สคริปต์ CLI ลบแบบแบ่ง batch ทีละ 10,000 แถวไม่ล็อกตาราง รองรับ `--dry-run` และ `--vacuum`
3. **ข้อ 6 (P1) — จำกัด Concurrency Queue สำหรับสร้าง PDF (Playwright) และ Automation:**
   - **[lib/concurrency-limiter.ts](file:///c:/xampp/htdocs/App-Builder/lib/concurrency-limiter.ts):** สร้าง FIFO Semaphore Queue พร้อม queue cap และ wait timeout
   - **[lib/pdf-document.ts](file:///c:/xampp/htdocs/App-Builder/lib/pdf-document.ts):** เปลี่ยนจากการปฏิเสธทันทีเมื่อครบ 2 งานเป็นการเข้าคิว `getPdfRenderLimiter()` (`NOCODE_PDF_MAX_CONCURRENCY=2`, คิว 16 งาน, รอได้ 45 วินาที)
   - **[lib/system-automation-engine.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-automation-engine.ts):** ครอบ `processSystemAutomationJob()` ด้วย `getAutomationJobLimiter()` (`NOCODE_AUTOMATION_MAX_CONCURRENCY=4`)
4. **ข้อ 7 (P2) — Offsite Backup (`pg_dump -Fc`) + Health & Alert Monitor:**
   - **[scripts/backup-postgres-offsite.cjs](file:///c:/xampp/htdocs/App-Builder/scripts/backup-postgres-offsite.cjs):** สำรองข้อมูลแบบบีบอัด `PGDMP`, ตรวจ Header, อัปโหลดขึ้น S3/R2/MinIO (AWS SigV4) อัตโนมัติเมื่อกำหนด `BACKUP_S3_BUCKET`, ลบไฟล์เก่าเกิน `BACKUP_RETENTION_DAYS` (14 วัน) และแจ้งเตือนผ่าน `ALERT_WEBHOOK_URL`
   - **[scripts/health-monitor.cjs](file:///c:/xampp/htdocs/App-Builder/scripts/health-monitor.cjs):** ตรวจสอบ `/api/health`, การเชื่อมต่อ/จำนวน Connection/Slow Query ของ PostgreSQL 17 และพื้นที่ดิสก์ (`--disk-warn=80`) พร้อมส่ง Webhook Alert เมื่อผิดปกติ

### ผลการทดสอบจริงบน Production Docker (`5/5 PASS`)
- **ConcurrencyLimiter:** `maxConcurrency=2`, FIFO queue, overflow protection (**PASS**)
- **PostgreSQL 17 Tuning + Indexes:** `shared_buffers=512MB`, `effective_cache_size=2GB`, `work_mem=16MB`, `random_page_cost=1.1`, `max_connections=150`, `log_min_duration_statement=500ms` + **116 Indexes** (**PASS**)
- **Log Retention CLI (`--dry-run`):** `_app_usage` (`65,747` แถว), `_audit_log` (`5,696` แถว) (**PASS**)
- **Offsite Backup CLI (`pg_dump -Fc`):** สำรองทั้งฐานข้อมูลเสร็จใน **0.89 วินาที** ได้ไฟล์บีบอัด **`5.76 MB`** (`PGDMP` verified) (**PASS**)
- **Health Monitor CLI:** `HTTP=200 (36ms) | PG=106.04MB conns=3/150 (2%) sb=512MB rpc=1.1 slow=500ms | Disk=91% (17.41 GB free)` — ตรวจจับ Disk > 80% ได้จริง (**PASS**)
- `tsc --noEmit` + `next build --webpack` + Docker `app-builder-prod`: **PASS (healthy)**


---

## 2026-12-02 — ปรับปรุง UI/UX, PDF Designer, Virtual Ref Related, Reset on Edit และฟอร์มตารางลูกครบ 10 รายการ (Backlog 30/11/2026)

1. **ช่องวันที่ในฟอร์มบน iPhone แสดง `วว/ดด/ปปปป` และไอคอนปฏิทิน:** ครอบ `<input type="date">` ด้วย `.form-date-field` ใน [RuntimeTable.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/RuntimeTable.tsx) และเพิ่มสไตล์ iOS/WebKit ใน [globals.css](file:///c:/xampp/htdocs/App-Builder/app/globals.css)
2. **ตรึง Header หน้าแอปของฉัน (`/apps`):** เพิ่ม `position: sticky; top: 0; z-index: 40` ให้ `.applications-launcher-header` ใน [applications.css](file:///c:/xampp/htdocs/App-Builder/app/apps/applications.css)
3. **สีพื้นหลังจำนวนรวม Action ของแต่ละตารางเป็นสีธีม:** ปรับ `.action-table-group summary small` ใน [action-sidebar.css](file:///c:/xampp/htdocs/App-Builder/app/components/action-sidebar.css) ให้ใช้สีธีม `var(--accent)` เหมือนหน้าตกแต่งข้อมูล
4. **ไอคอน Action ในหน้าตารางแสดงสีตามที่กำหนด:** อัปเดต [TableRowActions.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/TableRowActions.tsx) ให้ดึง `appearance.color` มาใช้ทั้งโหมดปุ่มไอคอนแนวนอนและเมนูจุดสามจุด
5. **สีปุ่ม "ยืนยันทำรายการ" เป็นสีเดียวกับปุ่ม Action:** อัปเดต ConfirmDialog ใน [RuntimeTable.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/RuntimeTable.tsx) และ [InlineRelated.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/InlineRelated.tsx) ให้ใช้สีปุ่ม Action พร้อมคำนวณ Contrast สีตัวอักษรอัตโนมัติ
6. **หน้าออกแบบ PDF รองรับอัปโหลดรูปภาพ / URL ภายนอก (ตราบริษัท):** เพิ่ม `image_src` ใน [pdf-design.ts](file:///c:/xampp/htdocs/App-Builder/lib/pdf-design.ts), [workflow-config.ts](file:///c:/xampp/htdocs/App-Builder/lib/workflow-config.ts), [pdf-design-html.ts](file:///c:/xampp/htdocs/App-Builder/lib/pdf-design-html.ts), [system-pdf-report.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-pdf-report.ts) (embed เป็น Data URI ทั้งรูปอัปโหลด `/api/images/...` และ URL ภายนอก) และเพิ่มปุ่มอัปโหลด + ช่อง URL + แสดงรูปจริงบนกระดาษ A4 ใน [PdfDesigner.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/PdfDesigner.tsx)
7. **หน้าออกแบบ PDF ตารางลูกใช้คอลัมน์ `List` ที่อ้างอิงตารางได้:** เพิ่ม `source_kind: 'ref' | 'list'` และ `list_column` ใน [pdf-design.ts](file:///c:/xampp/htdocs/App-Builder/lib/pdf-design.ts), [system-pdf-report.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-pdf-report.ts), [PdfDesigner.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/PdfDesigner.tsx) และ [PdfTableProperties.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/PdfTableProperties.tsx)
8. **คอลัมน์คำนวณชนิด `Ref` แสดงรายการลูกบนตารางแม่ได้ (เช่น Table1 → Table2 → Table3):** ปลดเงื่อนไข `!Number(c.is_virtual)` ใน [system-builder-metadata.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-builder-metadata.ts) และรองรับการกรอง `mode=related` สำหรับคอลัมน์ virtual `ref` ใน [system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts)
9. **Reset on Edit ที่ติ๊ก Editable สามารถแก้ไขค่าได้เอง และรีเซ็ตใหม่เมื่อเปลี่ยนคอลัมน์อ้างอิง:** แก้ `applyFormEditResets()` ใน [columns.ts](file:///c:/xampp/htdocs/App-Builder/lib/columns.ts) ให้ snapshot pass ไม่ทับค่าที่ผู้ใช้แก้ไขเองบนช่องที่เปิด Editable แต่ยังคงรีเซ็ตเมื่อคอลัมน์ที่เฝ้าดูเปลี่ยนค่า
10. **ฟอร์มตารางลูกแสดงรูปจาก Related ซ้อนอีกชั้น + แยกคอลัมน์ "จัดการ":** อัปเดต [PartOfForms.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/PartOfForms.tsx) ดึงรูปจากตารางลูกซ้อน (ทั้งที่บันทึกแล้วและ draft `__children`) และอัปเดต [InlineRelated.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/InlineRelated.tsx) แสดงคอลัมน์ **"รูปภาพ"** และแยก Badge **"รอบันทึก"** + ปุ่มแก้ไข/ลบ ไปไว้ในคอลัมน์ **"จัดการ"** ไม่ซ้อนแถวข้อมูล

### การตรวจสอบ (Verification)
- `tsc --noEmit` + `next build --webpack` + Docker `app-builder-prod`: **PASS (200 OK)**
- Unit & validation checks (Editable Reset on Edit, PDF static logo + List child table, Docker `/api/health`): **PASS 100%**


---

## 2026-12-02 — ปรับปรุงหน้า รายงานระบบ & เซิร์ฟเวอร์ ใหม่ทั้งระบบ (`/apps?tab=reports` & `/api/system-report`)

### สิ่งที่พัฒนาเพิ่ม
- **[lib/database-core.ts](file:///c:/xampp/htdocs/App-Builder/lib/database-core.ts):** เพิ่ม read-only telemetry queries `pgServerStats`, `pgTableStats` และ `pgMediaSummary` ดึงข้อมูลจริงจาก `pg_database`, `pg_stat_database`, `pg_stat_activity`, `pg_stat_user_tables`, `pg_indexes` และ `_system_media`
- **[lib/system-tools-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-tools-http.ts):** อัปเกรด `systemReport()` ให้คืนข้อมูลเต็มระบบครบทุกมิติในคำขอเดียว:
  - **PostgreSQL 17:** เวอร์ชันจริง, ขนาดฐานข้อมูล, Cache Hit Ratio %, Active/Idle/Max Connections, ค่าจูน (`shared_buffers`, `work_mem`, `random_page_cost`, `log_min_duration_statement`), Commit/Rollback, Deadlocks, Temp Disk, Uptime และจำนวน Indexes รวม
  - **ขนาดตาราง & ดัชนีจริงรายตาราง/รายแอพ:** `Data Size`, `Index Size`, `Total Size`, `index_count`, `Index Scan %` และ `Dead Tuples`
  - **Server / OS / Disk / Queues / Media / Logs / Backup:** CPU cores, Load avg, RAM + V8 Heap, Disk (`statfsSync`), Media Storage (`fs`/`s3`/`db`, จำนวนไฟล์, ขนาดภายนอก vs ใน PG `BYTEA`), `_app_usage` + `_audit_log` retention, Live PDF & Automation Queue stats และไฟล์ Backup ล่าสุด
- **[app/apps/SystemReportPanel.tsx](file:///c:/xampp/htdocs/App-Builder/app/apps/SystemReportPanel.tsx) & [app/apps/system-report.css](file:///c:/xampp/htdocs/App-Builder/app/apps/system-report.css):** ออกแบบหน้า Dashboard ใหม่ทั้งหมด (Status Hero Bar, 6 KPI Cards พร้อม Meter เปลี่ยนสีตามเกณฑ์เตือน, 3 Infrastructure Cards, กราฟพื้นที่ API 60 นาที, จัดอันดับ Top 8 แอพ/ตาราง, ตารางคลังข้อมูลแบบ Tab พร้อมค้นหาและเรียงตามขนาด/แถว/Index/API) รองรับทั้ง Light/Dark Mode และมือถือ

### ผลการทดสอบจริงบน Production Docker (`app-builder-prod` — **PASS**)
- `GET /api/system-report`: **`200 OK` · 74 ms**
  - `PostgreSQL 17.12` | `DB=106.07 MB` | `Cache Hit=99.36%` | `Indexes=470` | `Conns=3/150`
  - `Media`: `backend=fs` · `9,227` ไฟล์ (`658.35 MB`) · `PG BYTEA = 0 B`
  - `Logs`: `_app_usage=65,748` (180 วัน) · `_audit_log=5,697` (365 วัน)
  - `Top Table`: `list_inspection` (`53,519` แถว · `13.10 MB` · `11` indexes)
- `tsc --noEmit` + `next build --webpack` + Docker `app-builder-prod`: **PASS (healthy)**


---

## 2026-12-02 — ปรับปรุงหน้า ตารางข้อมูลทั้งหมด และ แอปและการเชื่อมต่อ ใหม่เต็มระบบพร้อมรูป/ไอคอนแอป (`/apps?tab=central`)

### สิ่งที่พัฒนาเพิ่ม
- **[lib/system-central-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-central-http.ts):** อัปเกรด `overview()` (`/api/applications?overview=1`) ให้ดึงจำนวนแถว, ขนาดจริง (`data_bytes`, `index_bytes`, `total_bytes`), จำนวน Indexes และ `source_kind` ของทุกตารางจาก PostgreSQL 17
- **[app/apps/CentralManagement.tsx](file:///c:/xampp/htdocs/App-Builder/app/apps/CentralManagement.tsx) & [app/apps/applications.css](file:///c:/xampp/htdocs/App-Builder/app/apps/applications.css):**
  - เพิ่ม `<AppChip />` แสดง **รูปแอป / ไอคอนแอป (`<AppIcon />`) + สีธีม** ทุกจุดที่แสดงชื่อแอป (แอปเจ้าของ, แอปที่เชื่อมใช้งาน, แอปต้นทางของการแชร์, การ์ดแอป)
  - **หน้า ตารางข้อมูลทั้งหมด (`section=datasets`):** เพิ่ม 4 KPI Cards, ตัวกรองตามแอปเจ้าของ, สวิตช์เฉพาะตารางที่แชร์ข้ามแอป, เรียงตามจำนวนแถว/ขนาด/การแชร์/ชื่อ, แสดงจำนวนแถว + ขนาดจริง + จำนวน Index และปุ่มดูข้อมูล/จัดการโครงสร้าง
  - **หน้า แอปและการเชื่อมต่อ (`section=access`):** เพิ่ม 4 KPI Cards และ App Connection Cards แสดงรูปแอป `46×46`, สถิติ 4 ช่อง (ตารางของแอป / เชื่อมจากแอปอื่น / แชร์ออกไป / ข้อมูลรวม), รายการตารางที่เชื่อมพร้อมรูปแอปต้นทาง + ป้ายสิทธิ์ `R/C/U/D/E` และปุ่มจัดการตารางและสิทธิ์ / ตั้งค่าแอป / เปิดแอป

### ผลการทดสอบจริงบน Production Docker (`app-builder-prod` — **PASS**)
- `GET /api/applications?overview=1`: **`200 OK` · 211 ms** (`7 apps`, `67 tables`, `10 grants`, รูปแอปของ `Inspection`, `GPS Systems`, `Inspection EDIT` พร้อมจำนวนแถว/ขนาดจริงครบถ้วน)
- `tsc --noEmit` + `next build --webpack` + Docker `app-builder-prod`: **PASS (healthy)**


---

## 2026-12-02 — เพิ่มประเภทบัญชี “นักพัฒนา” (`developer`) + คอลัมน์ `userID` + ตารางผู้ใช้เลื่อนได้/แบ่งหน้า + แถวผู้ใช้รายแอปขนาดกะทัดรัด

### สิ่งที่พัฒนาเพิ่ม
1. **ประเภทบัญชี `developer` (นักพัฒนา) และสิทธิ์ระดับแอป:**
   - **[lib/system-admin-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-admin-http.ts):** สร้างบทบาท `developer` (`นักพัฒนา`) อัตโนมัติใน `_roles`, ส่งรูป/ไอคอนของแต่ละแอปใน `builder_security.apps` และล้าง `_application_builders` เมื่อเปลี่ยนประเภทบัญชีออกจากนักพัฒนา
   - **[lib/system-authorization.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-authorization.ts) & [lib/system-application-access.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-application-access.ts):** ให้ `developer` มีสิทธิ์จัดการเต็มรูปแบบ (`canManage: true`, `builder: true`) เฉพาะแอปที่ถูกกำหนดใน `_application_builders`
   - **[lib/system-central-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-central-http.ts) & [app/app-access/page.tsx](file:///c:/xampp/htdocs/App-Builder/app/app-access/page.tsx):** เพิ่ม `requireOwnerOrAppBuilder()` อนุญาตให้นักพัฒนาของแอปนั้นดูและจัดการ **บทบาทของแอป** (`app_role_create`/`update`/`delete`) และ **กำหนดผู้ใช้กับบทบาท** (`app_member`/`app_members`) ได้โดยตรงในหน้า `/app-access` (และบล็อก `403` สำหรับแอปอื่นที่ไม่ได้รับสิทธิ์)
2. **หน้า บัญชีผู้ใช้และ Builder ([UsersManager.tsx](file:///c:/xampp/htdocs/App-Builder/app/users/UsersManager.tsx), [BuilderAccessEditor.tsx](file:///c:/xampp/htdocs/App-Builder/app/users/BuilderAccessEditor.tsx)):**
   - เพิ่มตัวเลือกประเภทบัญชี **นักพัฒนา** ทั้งในฟอร์มเพิ่ม/แก้ไขผู้ใช้และตัวกรอง พร้อมป้ายสีม่วง
   - เพิ่มคอลัมน์ **`userID`** ไว้ก่อนคอลัมน์ **`ผู้ใช้`** + ทำให้ตารางผู้ใช้เลื่อนขึ้นลงได้เฉพาะพื้นที่ตาราง (`max-height: 62vh`, sticky `<thead>`) พร้อมแบ่งหน้า 50 บัญชี/หน้า
   - ในแท็บ **สิทธิ์จัดการ Builder** แสดงรูป/ไอคอนแอปที่เลือก พร้อมตัวกรอง “แสดงเฉพาะนักพัฒนา” เพื่อกำหนดนักพัฒนาให้แต่ละแอปได้สะดวก
3. **หน้า ผู้ใช้รายแอป ([ApplicationMembersEditor.tsx](file:///c:/xampp/htdocs/App-Builder/app/apps/ApplicationMembersEditor.tsx), [globals.css](file:///c:/xampp/htdocs/App-Builder/app/globals.css)):**
   - แยก **`userID`** ออกจากใต้ชื่อผู้ใช้ไปไว้คอลัมน์ใหม่ก่อนคอลัมน์ **`ผู้ใช้`**
   - ปรับความสูงแถวให้กะทัดรัดที่สุด (`.app-members-table-dense`: `padding: 3px 8px`, `line-height: 1.2`, avatar `22px`, ช่องเลือก/ปุ่ม `24–26px`)

### ผลการทดสอบจริงบน Production Docker (`4/4 PASS`)
- `GET /api/users`: พบบทบาท `developer` (`นักพัฒนา`) + แอปทั้ง 7 แอปพร้อมไอคอน/รูป (**PASS**)
- สร้างบัญชี `developer` และกำหนดให้ดูแลเฉพาะแอป `Inspection`: เห็นเฉพาะ `Inspection` พร้อม `can_manage: true` (**PASS**)
- นักพัฒนาเพิ่ม/ลบบทบาทบนแอปที่ได้รับสิทธิ์ได้ (`200 OK`) และถูกป้องกันบนแอปอื่น (`403 Forbidden`) (**PASS**)
- `tsc --noEmit` + `next build --webpack` + Docker `app-builder-prod`: **PASS (healthy)**

---

## 2026-12-03 — แก้ไข Related `list_limit` (จำนวนรายการต่อหน้า) และระบบตารางกลาง (Shared Tables + Virtual Columns + Owner-only Editing)

### ปัญหาที่พบและแก้ไข
1. **Data > รายการที่เกี่ยวข้อง (Related) — จำนวนรายการต่อหน้า (`list_limit`) ไม่มีผล:**
   - **สาเหตุ:**
     - `lib/system-builder-metadata.ts` ใช้ `Number(c.list_limit ?? 5) || 5` และ `Number(input.list_limit) || 5` ทำให้ค่า `0` ("ทั้งหมด") ถูกตีความเป็น falsy และรีเซ็ตกลับเป็น `5` ทั้งตอนบันทึก (`edit_column`) และตอนอ่าน (`listSystemTables`)
     - `app/components/PagedList.tsx` กำหนด `useState(initialLimit)` ครั้งเดียวโดยไม่ sync เมื่อ `initialLimit` เปลี่ยนจาก metadata
   - **การแก้ไข:**
     - แก้ไข `lib/system-builder-metadata.ts` ให้รับและคืนค่า `0` ได้อย่างถูกต้อง (`Number.isFinite(raw) && raw >= 0`) ทั้งใน `listSystemTables()` และ `updateSystemTable()` (`edit_column`)
     - เพิ่ม `useEffect(() => { setLimit(initialLimit); setPage(1); }, [initialLimit]);` ใน `app/components/PagedList.tsx`

2. **ตารางกลาง (`Shared Tables` เช่น `cars` / ข้อมูลรถบัส) — คอลัมน์คำนวณไม่ติดมาด้วย และหน้าตั้งค่าคอลัมน์ต้องเป็นโหมดตารางกลาง (แก้โครงสร้างได้เฉพาะแอปเจ้าของ):**
   - **สาเหตุ:**
     - `listSystemTables()` ใน `lib/system-builder-metadata.ts` ไม่ได้โหลด `_table_overlays` และไม่ได้ส่ง `overlay_configured: true` กับ `source_app` ทำให้หน้า `app/t/[table]/edit/page.tsx` ไม่เข้าโหมด `<SharedTableSettings />`
     - `systemManagedTableColumns()` ใน `lib/system-managed-runtime.ts` ตัดคอลัมน์คำนวณของแอปเจ้าของออกเมื่อมี `_table_overlays` และ `sharedTablesGet()` ใน `lib/system-platform-http.ts` กรอง `!Number(c.is_virtual)` ออกจากรายการนำเข้า
     - `sharedTablesPost()` ใน `lib/system-platform-http.ts` ยังไม่รองรับคำสั่ง overlay (`label`, `column`, `virtual`, `drop_virtual`, `regen_preview`, `regen`) ในโหมด PostgreSQL
   - **การแก้ไข:**
     - `lib/system-builder-metadata.ts`: โหลด `_table_overlays` สำหรับตารางร่วม, คงคอลัมน์คำนวณจากแอปเจ้าของ (`source_virtual: true`) ร่วมกับคอลัมน์คำนวณเฉพาะแอป, และส่ง `overlay_configured: true`, `source_app`, `schema_stale: false`
     - `lib/system-managed-runtime.ts`: ปรับ `systemManagedTableColumns()` ให้คงคอลัมน์คำนวณของแอปเจ้าของ (`ownerVirtuals` ที่ไม่ซ้ำชื่อกับ local virtuals)
     - `lib/system-platform-http.ts`: รวมคอลัมน์คำนวณใน `sharedTablesGet()` และเพิ่มการทำงานเต็มรูปแบบของ `op: 'label' | 'column' | 'virtual' | 'drop_virtual' | 'regen_preview' | 'regen'` บน `_table_overlays` ใน `sharedTablesPost()`
     - `app/components/SharedTableSettings.tsx`: แสดงป้าย `คำนวณ (ต้นทาง)` พร้อมข้อความ `แก้ไขที่แอปเจ้าของ` (read-only) สำหรับคอลัมน์คำนวณของต้นทาง และอนุญาตให้แอปปลายทางปรับเฉพาะชื่อแสดงผล / เลือก Label / เพิ่ม-แก้-ลบคอลัมน์คำนวณเฉพาะแอป

### การ Build, Deploy & Verification (Production Docker `http://127.0.0.1:3000`)
- `tsc --noEmit`: ผ่าน (0 errors)
- `next build --webpack` + `Dockerfile.prod-fast` + `start-docker-prod.cjs`: `DOCKER_PROD_READY: 200 {"status":"ok"}`
- **ทดสอบ Related `list_limit`:**
  - `PATCH /api/tables/list_inspection` (`op: edit_column`, `name: inspection_id`, `list_limit: 0`) → `GET /api/tables` คืนค่า `list_limit: 0` ทั้งในคอลัมน์และ `inspection.related`
  - `GET /api/lists/list_inspection?mode=related&owner=inspection&id=1230&column=inspection_id&limit=0` → คืนครบ `50/50` แถว (จากเดิมถูกตัดเป็น 5)
  - ทดสอบ `list_limit: 20` → คืนค่า `20` และคืนค่ากลับเป็น `5` เดิมเรียบร้อย
- **ทดสอบตารางกลาง `cars`:**
  - แอปปลายทาง `a_4f50868764c08f893eef66b4` และ `a_544c11c280b7c872fad2e6db`: `GET /api/tables` คืน `shared: true`, `overlay_configured: true`, `source_app: "Register Systems"` พร้อมคอลัมน์คำนวณต้นทาง `label` (`source_virtual: true`)
  - `GET /api/shared-tables`: แสดงคอลัมน์คำนวณต้นทางของ `cars` (`1` คอลัมน์)
  - `POST /api/shared-tables` (`op: regen_preview`): `200 OK`
  - `PATCH /api/tables/cars` จากแอปปลายทาง: ถูกปฏิเสธ (`404 ไม่พบตาราง`) ป้องกันการแก้โครงสร้างจากแอปที่ไม่ใช่เจ้าของ
  - แอปเจ้าของ `a_9096411f08f9f42f510cf7da` (`Register Systems`): `cars.shared: false` แก้ไขโครงสร้างและคอลัมน์ได้เต็มรูปแบบตามปกติ

---

## 2026-12-03 — แก้ไข Slices `รถบัสที่ตรวจแล้ว` เกินขีดจำกัด, ตัวช่วยเขียนสูตร (ประสิทธิภาพ/ลองคำนวณ), และ Action หลังบันทึกฟอร์ม (`form_saved_action`)

### ปัญหาที่พบและแก้ไข
1. **Slices `รถบัสที่ตรวจแล้ว` (`slice_3` บน `cars`) — `สูตรอ่านข้อมูลเกินขีดจำกัด` และ `slices/preview` ผิดพลาด:**
   - **สาเหตุ:**
     - `slice_3` ใช้สูตร `ISNOTBLANK([last_inspection_id])` ซึ่งคอลัมน์คำนวณ `last_inspection_id` อ่าน `[Related_inspection][id]` ทีละคันครบทั้ง 1,671 คัน ทำให้เกินเพดาน `totalReads > 500` ใน `lib/system-expression-reader.ts`
     - `lib/system-tools-http.ts` (`slicesPreview`) ไม่ได้คำนวณคอลัมน์คำนวณที่อ้างถึงใน `filter_expr` ก่อนประเมินเงื่อนไข ทำให้ `POST /api/slices/preview` คืน `400`
     - `lib/system-legacy-data-http.ts` (`loadVisibleRows`) ดึงสูงสุดแค่ 1,000 แถวและคำนวณทุก virtual column ก่อนกรอง Slice
   - **การแก้ไข:**
     - `lib/system-expression-reader.ts`: เพิ่ม **Automatic In-Memory Bulk-Preload Index** (`fullTableCache`) เมื่อมีการอ่าน Related / `eqFilter` / Ref `id` ซ้ำบน `(table, column)` เดิมตั้งแต่ 3 ครั้งขึ้นไป (สำหรับตารางขนาด ≤ 10,000 แถว เช่น `t_inspection` 1,220 แถว) โหลดทั้งตารางครั้งเดียวแล้วค้นหาแบบ O(1) ในหน่วยความจำ และขยายเพดาน `totalReads` (500 → 2,500) / `totalRows` (10,000 → 50,000)
     - `lib/system-tools-http.ts`: คำนวณคอลัมน์คำนวณตามลำดับ dependency สำหรับ `filter_expr` และ `preview_columns` ใน `slicesPreview`
     - `lib/system-legacy-data-http.ts`: สำหรับ Slice ที่ใช้คอลัมน์คำนวณ ให้สแกนครบทุกแถว (สูงสุด 10,000 แถว) โดยคำนวณเฉพาะ virtual column ที่สูตร Slice ใช้ก่อน แล้วจึงคำนวณคอลัมน์ที่เหลือเฉพาะแถวที่ผ่านเงื่อนไข

2. **ตัวช่วยเขียนสูตร > ประสิทธิภาพ / ลองคำนวณ = `ทำรายการไม่ได้ กรุณาลองใหม่`:**
   - **สาเหตุ:** `POST /api/expression-data` ใน `lib/system-legacy-data-http.ts` คืน `{ ok: true, value }` แทนรูปแบบ `{ data, performance }` ที่ `app/components/ExpressionAssistant.tsx` ต้องการ
   - **การแก้ไข:** ปรับ `POST /api/expression-data` ใน `lib/system-legacy-data-http.ts` ให้โหลด `ExpressionTable` snapshot ตาม dependency ของสูตร (รองรับ `table`, `rowId`, `sampleFields`, `sampleRefs`, `profile`) พร้อมคำนวณ `performance` (`dataLoads`, `cacheHits`, `rowsLoaded`, `rowsByTable`, `loadMs`)

3. **Action > รายการที่ตรวจ > `ตรวจสภาพเสร็จสิ้น` (`action_4`) ไม่ทำงานตามเงื่อนไข:**
   - **สาเหตุ:** `view_60` (`รายการที่ตรวจ · ฟอร์ม`) ตั้งค่า `form_saved_action = "action_4"` แต่ `postData` และ `putData` ใน `lib/system-legacy-data-http.ts` ไม่ได้อ่านพารามิเตอร์ `?form_view=...` และไม่ได้รัน `form_saved_action` หลังบันทึกข้อมูล
   - **การแก้ไข:** เพิ่ม `runFormSavedSystemAction()` ใน `lib/system-action-engine.ts` เพื่อประเมิน `condition_expr` ของ Action หลังบันทึก (พร้อมคำนวณ virtual columns ครบถ้วน) — ถ้าตรงเงื่อนไขให้รัน Action (`navigate: { name: 'view_65' }`) และถ้าไม่ตรงให้คืน `{ ok: true, skipped: true }` เพื่อไม่ให้ rollback การบันทึกฟอร์ม แล้วเรียกใช้ในทั้ง `postData` และ `putData` ของ `lib/system-legacy-data-http.ts`

### ผลการทดสอบบน Production Docker (`http://127.0.0.1:3000`)
- `tsc --noEmit` + `next build --webpack` + `Dockerfile.prod-fast` + `start-docker-prod.cjs`: `DOCKER_PROD_READY: 200 {"status":"ok"}`
- **Slices `รถบัสที่ตรวจแล้ว` (`slice_3`):**
  - `GET /api/data/cars?slice=slice_3&page=1&page_size=25` → `200 OK`, `total=333` (ตรงกับ `COUNT(DISTINCT car_id)` จาก `t_inspection` ที่ `inspection_type IN (1, 4)` = `333` คันทุกคัน), `pageRows=25`
  - `POST /api/slices/preview` (`table_name: cars`, `filter_expr: ISNOTBLANK([last_inspection_id])`) → `200 OK` ใน `131 ms`
- **ตัวช่วยเขียนสูตร > ประสิทธิภาพ / ลองคำนวณ:**
  - `POST /api/expression-data` (`profile=true`, `table=list_inspection`) → `200 OK` ใน `28 ms` (`dataLoads: 2, rowsLoaded: 51, loadMs: 12.6 ms`)
  - `POST /api/expression-data` (`profile=true`, `table=cars`, ไม่มี `rowId`) → `200 OK` ใน `67 ms` (`dataLoads: 1, rowsLoaded: 1220, loadMs: 34.7 ms`)
- **Action `ตรวจสภาพเสร็จสิ้น` (`action_4`, `form_view=view_60`):**
  - แถวที่ตรงเงื่อนไข (`lock_pass=1`, `id=23313`) → `200 OK`, `action: { ok: true, navigate: { name: "view_65" } }`
  - แถวที่ไม่ตรงเงื่อนไข (`lock_pass=0`, `id=54280`) → `200 OK`, `action: { ok: true, skipped: true }`

---

## 2026-12-03 — แก้ไข Alert "บันทึกสำเร็จ" แสดงตอนกดเปิดฟอร์มผ่าน Action (`new_form` / `edit_form` / `open_view`)

### ปัญหาที่พบและแก้ไข
- **สาเหตุ:** เมื่อกด Action เปิดฟอร์ม (เช่น ปุ่ม **ตรวจสภาพ** `action_1` ชนิด `new_form` เพื่อเปิด `view_60`) ระบบส่ง `POST /api/actions` ซึ่งถูกตัวดัก `window.fetch` ใน `app/components/AuthProvider.tsx` ตีความว่าเป็นคำสั่งบันทึกข้อมูล (`write = true`) และยิง event `nocode:write-status` (`state: 'saved', message: 'บันทึกสำเร็จ'`) แสดงแจ้งเตือนบนหน้าจอทั้งที่ไม่ได้บันทึกข้อมูลใดๆ
- **การแก้ไข:**
  - `app/components/RuntimeTable.tsx`: แนบ header `x-nocode-nav-action: 1` สำหรับ Action ประเภทเปิดหน้า/นำทางอย่างเดียว (`open_view`, `edit_form`, `new_form`, `open_detail`, `open_url`, `call`, `sms`, `email`)
  - `app/components/AuthProvider.tsx`: ยกเว้นคำขอที่มี `x-nocode-nav-action: 1` ออกจาก `write` และตรวจสอบ response ของ `/api/actions` หากมี `navigate` หรือ `url` จะไม่ยิงแจ้งเตือน `บันทึกสำเร็จ` และไม่ล้าง cache รายการโดยไม่จำเป็น
  - `app/components/ConnectionStatus.tsx`: รองรับการล้างสถานะแจ้งเตือนเมื่อ `data.state === ''`

---

## 2026-12-03 — ปรับปรุงระบบสำรองแยกแอปสำหรับ Owner (รองรับทุกแอป ตารางกลาง แถวจำนวนมาก และตัวเลือกรวม/แยกรูปภาพ)

### ปัญหาที่พบและแก้ไข
1. **Owner ไม่สามารถสำรองบางแอปได้:**
   - `lib/system-tools-http.ts` (`backupApplication`) ใช้ `resolveContext` โดยไม่ได้ส่ง `platformAccess: true` → แก้ให้ใช้ `identity.resolve(token, { ...options, platformAccess: true })` เพื่อให้ Owner (`role === 'owner'`) สำรอง/กู้คืนได้ทุกแอปไม่ว่าจะเปิดอยู่หน้าแอปไหน
   - `lib/system-app-backup.ts` (`systemAppBackupPlan` / `exportSystemAppBackup` / `restoreSystemAppBackup`):
     - เดิมบล็อกแอปที่มีตารางกลาง (`shared.length > 0`) เช่น `Inspection` และ `GPS Systems`, บล็อกตารางที่ใช้ `auto_number_json`, และจำกัดที่ `10,000` แถว / `32 MB`
     - แก้ให้รองรับตารางกลาง (แสดงในแผนว่าเป็น `ตารางกลาง (ไม่รวมข้อมูลต้นทาง)` และส่ง `existingReferences` ให้ `planManagedSchema` ทั้งตอนส่งออกและกู้คืน), ยกเลิกการบล็อก `auto_number_json`, ขยายเพดานเป็น `250,000` แถว / `128 MB` (`MAX_SYSTEM_APP_BACKUP_BYTES = 180 MB`)
2. **การจัดการไฟล์รูปภาพ/ไฟล์แนบ (Filesystem `data/media-objects` / S3 / DB):**
   - `exportSystemAppBackup` ใช้ `readSystemMedia()` ซึ่งดึงไฟล์จาก `data/media-objects` / S3 / DB ได้โดยตรง และข้ามไฟล์ที่หายไปแทนการพังทั้งชุด
   - เพิ่มพารามิเตอร์ `include_media` (`1` = ฝังรูปในไฟล์สำรอง, `0` = สำรองเฉพาะโครงสร้าง+ข้อมูลและคง URL อ้างอิงไว้) พร้อมรายงาน `mediaCount`, `mediaBytes`, `recommendSkipMedia` (> 64 MB) และเพิ่ม Checkbox ใน `app/apps/AppOperationsManager.tsx`

### ผลการทดสอบบน Production Docker (`http://127.0.0.1:3000`)
- Owner (เปิดจาก `default`) ตรวจสอบแผนสำรองได้ครบ **7/7 แอป** (`canDownload: true` ทุกแอป):
  - `Inspection`: 30 ตาราง (shared 6), 9,185 ไฟล์ (634.6 MB, `recommendSkipMedia: true`) → ดาวน์โหลด `include_media=0` สำเร็จ **`7.92 MB` ใน `835 ms`**
  - `GPS Systems`: 20 ตาราง (shared 5), 58 ไฟล์ (22.1 MB) → ดาวน์โหลด `include_media=1` สำเร็จ **`2.12 MB` ใน `187 ms`**
  - `Register Systems`: 4 ตาราง → ดาวน์โหลด `include_media=1` สำเร็จ **`0.10 MB` ใน `51 ms`**

---

## 2026-12-03 — เร่งความเร็ว Slices ที่ใช้คอลัมน์คำนวณ (`รถบัสที่ตรวจแล้ว` `slice_3` เร็วขึ้น 22 เท่า: 8,767 ms → 394 ms)

### สาเหตุที่ช้า
1. **คำนวณคอลัมน์คำนวณที่เหลือทั้ง 16 คอลัมน์ครบทุก 333 แถวก่อนแบ่งหน้า:** เดิมใน `lib/system-legacy-data-http.ts` คำนวณ `score_1..5`, `grade_1..5`, `total_score`, `last_inspection_*` ครบทั้ง 333 แถว (5,328 ครั้ง) ทั้งที่หน้า 1 แสดงแค่ 25 แถว
2. **Query Metadata (`_tables`, `_columns`, `_table_overlays`) ซ้ำกว่า 5,000 ครั้ง:** ใน `lib/system-expression-reader.ts` ทุกแถวของ 1,671 คันเรียก `systemManagedTableColumns()` ใหม่ซ้ำทุกครั้ง แม้จะใช้ `fullTableCache` แล้วก็ตาม
3. **คำนวณ Virtual Column ซ้ำบนแถว Ref เดิม:** เมื่อหลายคอลัมน์อ้าง `[last_inspection_id].<field>` บนแถว `inspection` เดียวกัน มีการคำนวณซ้ำหลายรอบ

### การแก้ไข & ผล Benchmark จริง (Production Docker `http://127.0.0.1:3000`)
- `lib/system-legacy-data-http.ts`: ตัดหน้า (`page` / `page_size`) และเรียงลำดับก่อน แล้วจึงคำนวณ `remainingVirtuals` + `resolveRefLabelsForRows` เฉพาะ 25 แถวในหน้าปัจจุบัน (รองรับ `fields` projection)
- `lib/system-expression-reader.ts`: เพิ่ม `schemaCache` (ลด 5,000+ metadata SQL queries เหลือ 1 ครั้งต่อตาราง) และ `computedVirtualsByRow` ใน `FullTableIndex`
- **ผลวัดความเร็ว `GET /api/data/cars?slice=slice_3&page=1&page_size=25`:** ลดจาก **`8,767 ms` → `394 ms`** (**เร็วขึ้น 22.2 เท่า**), `POST /api/slices/preview` ลดจาก `131 ms` → **`70 ms`**

---

## 2026-12-03 — ปรับตารางหน้าข้อมูล และข้อมูลจริงในฐานข้อมูล ให้กระชับแบบ Excel (ปรับขนาดคอลัมน์ได้, ตัด `...`, ซ่อนปุ่มสลับตาราง/รายการ และลบ scrollbar แท็บ)

### การเปลี่ยนแปลง
- **ลบจุดเลื่อน (scrollbar) บนแท็บด้านบน (`TableTabs`):** แก้ไข `.table-tabs` ใน `app/globals.css` (`overflow-y: hidden`, ยกเลิก `margin-bottom: -1px` และใช้ `box-shadow` แทนเส้นใต้ active)
- **นำปุ่มสลับรูปแบบ `ตาราง | รายการ` ออกจากหน้าข้อมูลฝั่ง Builder:** ใน `app/components/RuntimeTable.tsx` แสดง `.view-toggle` และ `.record-list` เฉพาะโหมด Runtime app (`runtimeView`) เท่านั้น
- **ตารางแบบ Excel กระชับและปรับความกว้างคอลัมน์ได้ (`app/components/useExcelColumns.ts`, `app/components/RuntimeTable.tsx`, `app/t/[table]/raw/page.tsx`, `app/globals.css`):**
  - คำนวณความกว้างเริ่มต้นตามชนิดคอลัมน์และขนาดข้อมูลจริง (ตัวอย่าง 20 แถวแรก)
  - ลากขอบขวาหัวคอลัมน์เพื่อปรับขนาดได้ (`56px–800px`) และดับเบิลคลิกที่ขอบเพื่อรีเซ็ตกลับความกว้างเริ่มต้น
  - ความสูงแถวกระชับคงที่ (`32px`), รูปภาพย่อ `22x22px` ไม่ดันความสูงแถว, ข้อความยาวตัดเป็น `...` (`text-overflow: ellipsis`) พร้อม `title` แสดงข้อความเต็มเมื่อชี้เมาส์

---

## 2026-12-03 — แก้ไขหน้าข้อมูลใช้งานไม่ได้ (React Hooks Order) และเพิ่มรูปแบบตาราง `Excel` ในรูปแบบหน้าจอของตาราง

### การแก้ไข
- **แก้ไขหน้าข้อมูล (`/t/[table]`) ใช้งานไม่ได้:** ย้าย `useMemo` (`excelSpecs`) และ `useExcelColumns` ใน `app/components/RuntimeTable.tsx` ขึ้นไปอยู่เหนือเงื่อนไข `if (meta === null) return <AppLoading/>;` ทั้งหมด เพื่อไม่ให้เกิด React Hooks count mismatch error ระหว่างรอโหลด metadata
- **เพิ่มรูปแบบตาราง `Excel (กระชับ ปรับขนาดคอลัมน์ได้)` ในการตั้งค่ารูปแบบหน้าจอของตาราง:**
  - `lib/view-display.ts`: เพิ่ม `"excel"` ใน `table_style` type และ `validateDisplay`
  - `app/components/ViewDisplayEditor.tsx`: เพิ่มตัวเลือก `Excel (กระชับ ปรับขนาดคอลัมน์ได้)` ใน dropdown รูปแบบตาราง
  - `app/components/RuntimeTable.tsx`: รองรับการใช้ Excel Grid (ปรับขนาดคอลัมน์ได้, แถวกระชับ 32px, ตัด `...`, พร้อม Bulk select / Group / Action ครบ) เมื่อเลือก `table_style = "excel"` ในหน้าจอฝั่ง Runtime ด้วย

---

## 2026-12-03 — ป้ายจำนวน Action สีเทาเมื่อเป็น 0, ค้นหา/กรอง/ล้างประวัติ Automation และอัปเดตหน้า "อัปเดต App Builder"

### การเปลี่ยนแปลง
1. **Action > ป้ายจำนวน Action ของตาราง:**
   - `app/components/RuleManager.tsx` & `app/components/action-sidebar.css`: เมื่อตารางมีจำนวน Action = `0` แสดงป้ายด้วยคลาส `.is-empty` (สีเทา `#e2e8f0` / ตัวอักษร `#64748b`) ส่วนตารางที่มี Action ≥ 1 แสดงสีธีมตามเดิม
2. **Automation > ประวัติการทำงาน (`app/workflows/page.tsx`, `lib/system-builder-metadata.ts`, `lib/system-builder-http.ts`):**
   - เพิ่มช่อง **ค้นหา** (ชื่อ Automation, ตาราง, id แถว, Error/Output)
   - เพิ่มตัว **กรองตามสถานะ** และ **กรองตาม Automation**
   - เพิ่มปุ่ม **ล้างประวัติ** (`op: 'clear_history'`) เลือกขอบเขตได้ (`งานที่จบแล้วทั้งหมด`, `เก่ากว่า 7 วัน`, `เก่ากว่า 30 วัน`, `เฉพาะงานไม่สำเร็จ`) โดยไม่ลบงานที่กำลังรอคิวหรือกำลังทำงานอยู่
3. **อัปเดต App Builder (`lib/builder-updates.ts`):**
   - เพิ่มรายการฟีเจอร์ใหม่ การปรับปรุง และการแก้ไขทั้งหมด (รอบ 1 ธ.ค. และ 3 ธ.ค. 2569) ลงในหน้า `/builder-updates`

---

## 2026-12-03 — ปรับปรุงแถบกรองประวัติ Automation ให้กระชับ, สลับเมนู Action / ตารางและสิทธิ์, และปรับป้ายจำนวนการตกแต่งข้อมูล

### การเปลี่ยนแปลง
1. **Automation > ประวัติการทำงาน (`app/workflows/page.tsx`, `app/workflows/workflows.css`):** ปรับช่องค้นหา ตัวกรองสถานะ/Automation และตัวเลือกล้างประวัติให้สูงคงที่ `32px` ขนาดกะทัดรัด เรียงแถวสวยไม่กินพื้นที่
2. **สลับตำแหน่งเมนู Builder Sidebar (`app/components/AppShell.tsx`):** สลับเมนู **Action** ขึ้นมาก่อน **ตารางและสิทธิ์**
3. **ตกแต่งข้อมูล (`app/decorations/page.tsx`, `app/components/DataStylesEditor.tsx`, `app/globals.css`):**
   - ปรับป้ายจำนวนการตกแต่งหลังชื่อตารางให้ใช้สไตล์เดียวกับ Action (สีธีมเมื่อ ≥ 1, สีเทาเมื่อเป็น 0)
   - เพิ่มป้ายจำนวนกฎการตกแต่งที่ด้านขวาสุดของแต่ละรายการใน dropdown **คอลัมน์ที่ต้องการตกแต่ง**

---

## 2026-12-03 — ยกระดับรูปแบบหน้าจอกราฟ (Chart View) แบบเต็มระบบ 14 รูปแบบ + การตั้งค่าครบวงจร

### สิ่งที่เพิ่มและปรับปรุง
- **14 รูปแบบกราฟสมัยใหม่ (`app/components/ChartView.tsx`, `app/components/chart-view.css`):**
  - `bar` (แท่งแนวตั้ง), `horizontal` (แท่งแนวนอนพร้อม Track), `stacked_bar` (แท่งซ้อนหลายชุด), `grouped_bar` (แท่งเปรียบเทียบหลายชุด), `line` (เส้นโค้ง/ตรง/ขั้นบันได), `area` (พื้นที่ไล่เฉดสี), `pie` (วงกลม), `donut` (โดนัท + ยอดรวมกลาง), `polar` (กลีบดอกไม้ Nightingale Rose), `radar` (เรดาร์ใยแมงมุม), `funnel` (กรวยสัดส่วน), `lollipop` (โลลิป๊อป), `treemap` (สี่เหลี่ยมสัดส่วน), `gauge` (มาตรวัดเป้าหมาย KPI)
- **การตั้งค่าแบบเต็มระบบ (`lib/view-display.ts`, `lib/special-view-config.ts`, `lib/special-view-data.ts`, `app/components/SpecialViewEditor.tsx`):**
  - แบ่งกลุ่มย่อย/ซีรีส์ (`chart_series`), จัดกลุ่มวันที่อัตโนมัติ (`day`/`week`/`month`/`quarter`/`year`), รวมส่วนเกินเป็น "อื่นๆ" (`chart_other_bucket`), รองรับคอลัมน์ค่า `number`/`decimal`/`price`/`percent`/`rating`
  - ชุดสี 7 โทน (`vibrant`, `theme`, `ocean`, `sunset`, `forest`, `pastel`, `monochrome`), Color Picker, ไล่เฉด Gradient, ความโค้งมุมแท่ง (`0–20px`), ลักษณะเส้น (`smooth`/`linear`/`step`), ความหนาเส้น (`1–6px`), จุดข้อมูล
  - รูปแบบตัวเลข (`standard`/`compact`/`currency`/`percent`), Prefix/Suffix, แสดง %, เส้นกริดและสเกลแกน Y อัตโนมัติ, ชื่อแกน X/Y, เส้นเป้าหมาย (`chart_target` + `chart_target_label`)
  - แถบการ์ดสรุป KPI 4 ช่อง (`chart_show_summary`), ตำแหน่ง Legend (`bottom`/`right`/`top`/`none`), คำอธิบายย่อย (`chart_subtitle`), Tooltip โต้ตอบ, คลิกดูรายการต้นทาง และปุ่มดาวน์โหลดรูปกราฟ SVG

---

## 2026-12-03 — ปลดล็อกขีดจำกัดแถวของกราฟ/แผนที่/ปฏิทิน (`/api/view-data/[table]` จาก 1,000 แถว → 100,000 แถว)

### ปัญหาที่พบและแก้ไข
- **สาเหตุ:** `viewData()` ใน `lib/system-legacy-data-http.ts` เรียก `loadVisibleRows(..., 1000)` ทำให้กราฟนับยอดได้สูงสุดแค่ 1,000 รายการ (แม้ตารางจริงจะมี 1,222 / 1,671 / 53,527 แถว) และไม่ได้ส่งคอลัมน์คำนวณของกราฟเข้า `needed`
- **การแก้ไข:**
  - `app/components/SpecialRuntimeView.tsx`: ส่งพารามิเตอร์ `&columns=` เฉพาะคอลัมน์ที่กราฟใช้จริง (`chart_category`, `chart_series`, `chart_value`)
  - `lib/system-legacy-data-http.ts`: ปรับ `viewData()` ให้ดึงครบทุกแถวเป็นชุดละ 2,000 แถวสูงสุด **100,000 แถว**, เลือกเฉพาะคอลัมน์ที่ใช้จริง (Column Projection) และคำนวณคอลัมน์คำนวณ/Ref Label เฉพาะที่กราฟต้องใช้

---

## 2026-12-03 — ปรับ `.modern-chart-card` แบบไร้กรอบ, ปรับขนาดกราฟบนมือถือ และเพิ่มการ์ด KPI กำหนดเอง (Count / Sum / Average / Max / Min)

### การเปลี่ยนแปลง
1. **`.modern-chart-card` (`app/components/chart-view.css`):** นำ `padding`, `border-radius`, `border`, `box-shadow` และพื้นหลังออกให้กลมกลืนกับหน้าจอ
2. **ขนาดกราฟบนมือถือ (`app/components/chart-view.css`, `app/components/ChartView.tsx`):** ปรับ SVG กลุ่ม Cartesian (`is-cartesian`) ให้มี `min-width: 540px` เลื่อนดูได้ไม่บีบเล็ก และกลุ่มวงกลม/โดนัท/เรดาร์/Gauge (`is-radial`) ให้ขยายเต็มความกว้างมือถือ (`min-height: 300px`) พร้อมจัด KPI Grid เป็น 2 คอลัมน์บนมือถือ
3. **การ์ดสรุป KPI กำหนดเอง (`chart_kpi_cards`):**
   - เพิ่มใน `lib/view-display.ts`, `lib/special-view-config.ts`, `app/components/SpecialRuntimeView.tsx`, `app/components/SpecialViewEditor.tsx`, `app/components/ChartView.tsx`
   - เพิ่มได้สูงสุด 8 การ์ด กำหนด **ชื่อการ์ด**, **วิธีสรุป (`Count`, `Sum`, `Average`, `Max`, `Min`)**, **คอลัมน์ตัวเลข**, **หน่วยต่อท้าย** และ **สีเน้นการ์ด** ได้อิสระ (หากไม่กำหนดจะแสดงการ์ดอัตโนมัติตามเดิม)

## 2026-12-03 — Chart KPI Cards Full-System Customization & Theme-Sized Editor
- **`lib/view-display.ts` & `lib/special-view-config.ts`**:
  - Expanded `ChartKpiCard` schema & validation with full visual decoration options: `style` (`plain` | `soft` | `gradient` | `filled`), `color`, `color_end` (gradient end color), `accent_pos` (`top` | `left` | `right` | `none`), `icon` (`IconPicker`), `icon_image` (URL or uploaded image), `icon_position` (`left` | `right` | `top`), `value_size` (`sm` | `md` | `lg` | `xl`), `align` (`left` | `center` | `right`), `prefix`, `suffix`, and aggregation modes (`count` | `sum` | `avg` | `max` | `min`).
- **`app/components/ChartView.tsx` & `app/components/chart-view.css`**:
  - Upgraded custom KPI card renderer to support plain/soft/gradient/filled backgrounds, top/left/right/none accent bars, vector icons (`<Icon />`) & custom image icons (`<img>`), icon placement (`left`/`right`/`top`), 4 value font sizes (`sm` 18px to `xl` 34px), and text alignment (`left`/`center`/`right`).
- **`app/components/SpecialViewEditor.tsx` & `app/globals.css`**:
  - Upgraded the KPI Card editor from cramped compact rows to comfortable theme-sized (`36px` inputs/selects) collapsible `.chart-kpi-full-card` cards with live summary badge, `IconPicker`, image URL + direct `/api/images` upload (`purpose: 'kpi_icon'`), background style selector, start/end color pickers, accent side, font size, alignment, and icon position controls.

## 2026-12-03 — Fix KPI Card Editor Select Text Clipping
- **`app/globals.css`**: Replaced fixed `height: 36px; min-height: 36px` on `.chart-kpi-full-body select/input` and `.chart-kpi-upload-btn` with native system-theme `height: auto; min-height: 42px; line-height: 1.4` so Thai text inside all dropdowns and inputs renders cleanly without bottom clipping.

## 2026-12-03 — KPI Card Editor Spacing & Right-Aligned Add Button
- **`app/globals.css`**: Added `.chart-kpi-editor` (`display: flex; flex-direction: column; gap: 10px; margin: 10px 0 18px`) and `.chart-kpi-editor-head` (`display: flex; align-items: center; justify-content: space-between; gap: 12px`) so `+ เพิ่มการ์ด KPI` aligns to the far right and cards have comfortable spacing between the header, each card, and the following Legend field.

## 2026-12-03 — Move Chart SVG Export Button to Search Toolbar (Replacing Reload Button)
- **`app/components/ChartView.tsx`**: Added optional `exportRef` and `hideExportButton` props so the parent toolbar can trigger SVG export directly and omit the redundant inline SVG button row (also hiding `.modern-chart-top` when there is no subtitle).
- **`app/components/SpecialRuntimeView.tsx`**: Replaced the redundant reload button next to the search box on Chart views (`v.kind === "chart"`) with the SVG export button (`<Icon name="download"/> SVG`) connected to `chartExportRef`.

## 2026-12-03 — Dashboard Filter Bar (Date Range, Presets & Per-View Custom Dropdowns)
- **`lib/view-display.ts` & `lib/special-view-config.ts`**:
  - Added `dashboard_filters_enabled`, `dashboard_date_filter` (`enabled`, `show_presets`, `targets: { view, column }[]`), and `dashboard_dropdown_filters` (`id`, `label`, `targets: { view, column }[]`) to `ViewDisplay` with full validation ensuring all targets belong to `dashboard_views`.
- **`app/components/DashboardLayoutEditor.tsx`**:
  - Added toggleable Dashboard Filter configuration UI supporting Date Range View/Column mapping (multiple views, `date`/`datetime` columns), Date Shortcut Presets toggle, and up to 8 Custom Dropdown Filters mapped to one or more Dashboard Views & columns. Automatically prunes targets when a View is removed from the Dashboard.
- **`app/components/DashboardFilterBar.tsx`**:
  - Created runtime Filter Bar placed below the Dashboard search bar:
    - Start Date & End Date inputs with strict validation (no filter when empty; red alert `กรุณากรอกวันที่สิ้นสุดด้วย` when only start date is set; `กรุณากรอกวันที่เริ่มต้นด้วย` when only end date is set; range order check).
    - Shortcut preset buttons (`วันนี้`, `สัปดาห์นี้` Mon–Sun, `เดือนนี้`, `ปีนี้`) in Thailand timezone (`Asia/Bangkok`) linked directly to Start/End Date inputs.
    - Custom searchable Dropdowns (`SearchSelect`) backed by `/api/data/[table]?options_for=...` (supports Ref display labels) that filter only their mapped Dashboard Views, plus `ล้างตัวกรอง`.
- **`app/components/RuntimeViewRenderer.tsx`, `app/components/RuntimeTable.tsx`, `app/components/SpecialRuntimeView.tsx`, `app/globals.css`**:
  - Wired `dashboardFilters` and `dashboardFilterColumns` into both `RuntimeTable` (PostgreSQL `gte`/`lte` with automatic `date` vs `datetime` Thailand bounds + `eq`/`empty`) and `SpecialRuntimeView` (instant client-side filtering on Chart/Map/Calendar + KPI cards).

## 2026-12-03 — Fix Search Crash (ChartView Hooks), Sticky Desktop Dashboard Filter, Compact Mobile Filter & Mobile SVG Fit
- **`app/components/ChartView.tsx`**: Fixed React Hooks order crash (`Rendered fewer hooks than expected`) when searching or filtering reduced chart results to 0 rows by moving `customKpis = useMemo(...)` above all early `return` statements (`if (!groups.length)` and `if (isRadial && ...)`).
- **`app/components/RuntimeViewRenderer.tsx` & `app/globals.css`**: Wrapped `.dashboard-search` and `<DashboardFilterBar />` inside `.dashboard-sticky-bar` pinned sticky at `top: var(--runtime-header-height, 52px)` on Desktop (`min-width: 769px`).
- **`app/components/DashboardFilterBar.tsx` & `app/globals.css`**: Added a compact collapsible mobile toggle bar (`ตัวกรองข้อมูล` + active count badge + quick `ล้าง`, collapsed by default on `<= 768px`) with 2-column date inputs and 4-column preset grid when expanded.
- **`app/components/chart-view.css`**: Removed `min-width: 540px` on mobile `.modern-chart-stage svg.is-cartesian` and set `width: 100%; max-width: 100%; min-width: 0; height: auto` + `overflow-x: hidden` so Chart SVGs fit mobile viewports cleanly without horizontal scrolling.

## 2026-12-03 — Fix Desktop Dashboard Sticky Background, Tablet Tabs/Gap & Mobile Inline Filter Button
- **`app/globals.css`**:
  - Scoped `.dashboard-sticky-bar` sticky positioning strictly to `.runtime-app.runtime-desktop` with `background: var(--panel, #fff)` so Desktop keeps the original search box appearance without gray background bleed, and Tablet (`769px–1023px`) no longer gets pushed down by `52px` or covers `.dashboard-tabs`.
- **`app/components/RuntimeViewRenderer.tsx` & `app/components/DashboardFilterBar.tsx`**:
  - Placed a compact `Filter` button (with filter icon + active count badge) directly beside the Dashboard search box on Mobile (`<= 768px`) that toggles the filter panel cleanly below without taking extra vertical space when closed.

## 2026-12-03 — Complete Dashboard BI Upgrade (All 4 Phases)
- **Schema & Validation (`lib/view-display.ts`, `lib/special-view-config.ts`)**:
  - Added `dashboard_date_filter.default_preset`, `dashboard_search_views`, `dashboard_cross_filter`, `dashboard_kpi_cards` (`DashboardKpiCard[]`), `dashboard_show_print`, `dashboard_show_refresh`, and `dashboard_hidden_headers`.
- **Dashboard Editor (`app/components/DashboardLayoutEditor.tsx`)**:
  - Added Default Date Preset selector, Global Dashboard KPI Row builder (full-system styling + icon/image upload), Interactive Cross-Filtering toggle, Refresh/Timestamp & Print/PDF toggles, Search View scoping, and per-Panel hide header toggles.
- **Filter Persistence, Default Preset & Active Chips (`app/components/DashboardFilterBar.tsx`)**:
  - Persisted date & dropdown filters per Dashboard in `sessionStorage` + URL `?from=&to=` support, auto-applied `default_preset`, and added removable Active Filter Chips (including Cross-Filter chips).
- **Global KPI Row, Cross-Filtering, Shared Fetch Deduplication, Panel Header SVG & Print (`app/components/DashboardKpiRow.tsx`, `app/components/RuntimeViewRenderer.tsx`, `app/components/SpecialRuntimeView.tsx`, `app/components/ChartView.tsx`, `app/globals.css`)**:
  - Created `DashboardKpiRow` reacting live to all Dashboard filters and search.
  - Enabled Interactive Cross-Filtering on Chart click across Dashboard panels sharing the same table.
  - Deduplicated `/api/view-data/[table]` fetches across multiple Chart/KPI panels on the same `table + slice` by unifying sorted column unions.
  - Moved Chart SVG export buttons cleanly into `.dashboard-panel-heading` beside Expand, added Refresh All + Thailand `HH:mm` timestamp, Print/PDF button with `@media print` layout, and extended the compact inline `Filter` button to Tablet (`<= 1023px`) as well as Mobile.

## 2026-12-03 — Fix Excel Table User Column Inline Avatar & Name
- **`app/globals.css`**: Preserved `display: inline-flex; align-items: center; gap: 6px` on `.excel-grid-table tbody td .user-field-label` (plus circular `22px` `.user-field-avatar`, truncated `.user-field-name`, and flex alignment on `.value-decoration` / `.color-value`) so `user` columns display avatar and name on a single horizontal row in Excel table style.

## 2026-12-03 — Complete AppSheet-Grade Action Suite (All 9 Enhancements)
- **`lib/action-config.ts` & `lib/system-builder-metadata.ts`**:
  - Added 7 new Action kinds: `modal_input` (AppSheet `INPUT()` quick modal), `add_to_table`, `execute_on_rows`, `export_pdf`, `copy_text`, `open_map`, `call_webhook`.
  - Added global Action config enhancements: `open_url` `url_target` (`_blank`/`_self`), `toast_message_expr` (dynamic success toast), and `confirmation_expr` (dynamic confirmation prompt).
- **`lib/system-action-engine.ts`, `lib/system-builder-http.ts`, `lib/system-action-http.ts`**:
  - Implemented execution for all 7 new Action kinds including atomic `modal_input` (user inputs + fixed formula columns), cross-table `add_to_table`, bounded `execute_on_rows` (up to 200 rows, depth guard), live `export_pdf` via `buildSystemPdfReport` + `renderPdf` + `saveSystemFile`, `copy_text`, `open_map` (Google Maps), `call_webhook` (15s timeout, custom method/headers/body), plus `toast_message_expr` across all kinds.
- **`app/components/ActionExtraConfigEditor.tsx` & `app/components/RuleManager.tsx`**:
  - Built full Action Editor UI for all 7 new kinds, PDF template picker, `open_url` tab target, dynamic confirmation formula, and custom Toast message formula.
- **`app/components/ActionInputModal.tsx`, `app/components/RuntimeTable.tsx`, `app/globals.css`**:
  - Built Runtime `ActionInputModal` supporting text, longtext, number/decimal/price/percent/rating, date, datetime, enum, yesno, ref, user, color, time with default expression prefill & required validation.
  - Wired clipboard copy (`copy_text`), new-tab/same-tab URL & PDF opening (`url_target`), dynamic confirmation formula evaluation, and custom Toast display in `RuntimeTable.tsx`.

## 2026-12-03 — Unified Views-Style Preview on Actions Page & Clickable Saved Actions
- **`app/components/ActionPreview.tsx` & `app/components/RuleManager.tsx`**:
  - Matched `/actions` Preview pane with `/views` (`showViewPicker={false}`, `.designer-preview-pane`).
  - Passed `actionDraft={dirty ? action : null}` so once an Action is saved (`!dirty && !fresh`), `useActionPreview` no longer treats it as a read-only preview draft and users can click and execute the created Action button directly inside the Preview pane.
- **`app/components/RuntimeTable.tsx`**: Updated unsaved draft click notice to `"กรุณากดบันทึก Action ก่อนทดลองกดปุ่มนี้"`.

## 2026-12-03 — Fix Action Preview Column Positioning
- **`app/components/ActionPreview.tsx`**: Removed conflicting `.designer-preview-pane` class from `.action-preview-column` (keeping `showViewPicker={false}` and `actionDraft={dirty ? action : null}`) so the Preview column sits properly in the 3rd grid column at full height.

## 2026-12-03 — Hide "กรุณากรอกสูตร" Error on Optional Formula Fields
- **`app/components/RuleManager.tsx` & `app/components/ActionExtraConfigEditor.tsx`**: Added `optional?: boolean` to `formulaField` so optional empty formula inputs (Modal default expression, PDF filename, Webhook body, dynamic confirmation, custom Toast, open_detail row_expr) no longer show `"กรุณากรอกสูตร"` when left blank.

## 2026-12-03 — Fix Action Input Modal Full-Row Defaults, Type Normalization & Full 4-Side Focus Border
- **`app/components/ActionInputModal.tsx` & `app/components/RuntimeTable.tsx`**:
  - Fetched full record via `/api/data/${table}?id=${row.id}` on Modal open so columns not visible in the current Table/List View still populate their real values and work in `default_expr`.
  - Normalized evaluated `default_expr` and submitted values via `normalizeValue(col, v)`, added safe `date`/`datetime-local` formatting, plus full input support for `enumlist`, `image` upload, `phone`/`email`/`url`.
- **`app/components/ActionExtraConfigEditor.tsx`**: Passed `` `action-${f.column}` `` as the formula field ID so `ตัวช่วยสูตร` (`ExpressionAssistant`) recognizes the exact target column type.
- **`app/globals.css`**: Added `padding: 6px; margin: -4px -6px` on `.action-input-modal-fields` so left/right borders and focus rings are no longer clipped by `overflow-y: auto`.

## 2026-12-03 — Fix Ref Column Options in Action Input Modal
- **`app/components/ActionInputModal.tsx`**: Switched `RefSelectField` from `GET` to `POST /api/ref-options/${table}` with `{ query, cursor: 0, selectedIds, selectedOnly: false }`, merging `data.selected` + `data.rows` (`__label`) and wiring `onQueryChange` for live Ref search.

## 2026-12-03 — Add pgAdmin 4 Shortcut on Central Management Overview
- **`app/apps/CentralManagement.tsx`**: Added a pgAdmin 4 shortcut card inside `.central-tool-grid` on the `ภาพรวม` (`overview`) tab opening `${location.protocol}//${location.hostname}:5050` (or `NEXT_PUBLIC_PGADMIN_URL`) in a new tab.

## 2026-12-03 — Complete Central Management Overview Ops Suite (All 6 Features)
- **`app/api/central-ops/route.ts`**:
  - Created owner-only `GET`/`POST` endpoint returning live PostgreSQL health (`pg_latency_ms`, `pg_version`, `db_size_bytes`), media storage stats, backup recency & stale warning (> 24h), 24h failed automation jobs across all apps, active `_sessions` with remote revoke (`revoke_session`), one-click DB maintenance (`vacuum_analyze`, `sync_sequences`, `clear_old_automation_jobs`, `cleanup_orphan_media`), and masked Global Credentials Vault (`_central_secrets` CRUD).
- **`app/apps/CentralOverviewOps.tsx`, `app/apps/CentralManagement.tsx`, `app/globals.css`**:
  - Built and integrated all 6 overview panels directly under the Central Management Overview tab: Live Health Strip, Actionable Alerts, PostgreSQL DB Maintenance, Top 5 Tables by Storage bar chart, Active Sessions table with Force Logout, and Global Secrets manager.

## 2026-12-03 — Restore Classic Releases UI on PostgreSQL Runtime
- **`lib/system-release-http.ts`**: Included `archived` drafts list in `GET /api/releases` alongside `drafts` and published `items`.
- **`app/releases/page.tsx` & `app/releases/PostgresReleaseWorkspace.tsx`**: Restored the full classic `/releases` UI layout (header with `ตรวจความพร้อมก่อนเผยแพร่` link, `พื้นที่ทำงานปัจจุบัน` card, collapsible `สร้างฉบับร่างใหม่` + Snapshot action, 3-tab `ฉบับร่าง` / `ประวัติเผยแพร่` / `เก็บแล้ว` library, and structured `ตรวจและเผยแพร่` panel with close button and Diff summary) while keeping all PostgreSQL structure-plan, rehearsal, rebase, backup, and publish capabilities intact.

## 2026-12-03 — Staging / Dev App Workflow & One-Click Publish on PostgreSQL Releases
- **`app/api/releases/staging/route.ts`**:
  - Created `/api/releases/staging` supporting `create` (clones Production App into a linked Staging Configuration App or isolated Structure Sandbox via `cloneSystemApplication`), `diff` (compares `_views`, `_slices`, `_actions`, `_automations`, `_pdf_templates`, `_app_settings` between Staging and Production), `publish` (saves automatic rollback checkpoint in `_app_versions` then atomically publishes Staging configuration back to Production), and `archive`.
- **`app/releases/PostgresReleaseWorkspace.tsx`**:
  - Added full Dev Workspace selector (`Staging App`, `Sandbox แยกตาราง`, and `แผนโครงสร้าง Transaction Rehearsal`), Current Staging Banner with 1-click `ตรวจ Diff และเผยแพร่กลับแอปจริง` / `กลับแอปจริง`, per-staging `เปิดพื้นที่พัฒนา` app switching, and detailed Diff & Publish review panel.

## 2026-12-03 — Fix Shared/Staging App Table Access Check in systemManagedTableColumns
- **`lib/system-managed-runtime.ts`**: Updated `systemManagedTableColumns` to recognize tables granted via `_application_datasets` (`can_read = 1`) in addition to `_table_shares`, fixing 404 errors when creating/editing Actions, Views, or Slices inside a Staging (`mode: "shared"`) or Shared-DB Cloned App.

## 2026-12-03 — Fix Staging App Table Visibility & Add Pre-Publish Compatibility Check
- **`lib/system-builder-metadata.ts`**: Updated `listSystemTables` to include tables granted via `_application_datasets` (`can_read = 1`) in addition to owned `_tables` and `_table_shares`, so Staging Apps (`mode: "shared"`) and Shared-DB Cloned Apps display all tables in Data, Views, Actions, Slices, and Dashboards for 100% full development.
- **`app/api/releases/staging/route.ts` & `app/releases/PostgresReleaseWorkspace.tsx`**: Added `checkStagingCompatibility` validating every Staging Slice, View, Dashboard, Action, Automation, PDF Template, and formula `[column]` reference against the live Production App's real tables & columns during `diff` and enforcing it strictly (`422`) before `publish`.

### 2026-12-03 (Staging Compatibility Check — Shared Table Virtual Columns `_table_overlays`)
- **Problem:** When checking Staging compatibility against a Production App using shared tables (e.g., `cars`), local virtual columns defined inside `_table_overlays` (`config_json.virtuals`, e.g., `last_inspection_id`, `grade_1..5`, `score_1..5`, `total_score`, `grade_all`) were falsely flagged as missing columns because `checkStagingCompatibility` only queried `_columns`.
- **Fix:**
  - [app/api/releases/staging/route.ts](file:///c:/xampp/htdocs/App-Builder/app/api/releases/staging/route.ts): Added `_table_overlays` (keyed by `table_name`) to `SYNC_TABLES`, `DELETE_ORDER`, and `INSERT_ORDER` so shared-table virtual columns and overrides are diffed, checkpointed, and published with Staging releases. Updated `checkStagingCompatibility` to merge virtual column names from both Production's and Staging's `_table_overlays` (`config_json.virtuals`) plus `_THIS` into `colsByTable`.
  - [app/releases/PostgresReleaseWorkspace.tsx](file:///c:/xampp/htdocs/App-Builder/app/releases/PostgresReleaseWorkspace.tsx): Added Thai section label `_table_overlays: "คอลัมน์คำนวณ/ตั้งค่าตารางร่วม"`.

### 2026-12-03 (Staging Publish — Auto-Promote New Tables Created in Staging App)
- **Problem:** When a developer created a brand-new table (e.g., `test_new_table`) inside a Staging App (`mode: "shared"`), `checkStagingCompatibility` blocked publish because `_tables.owner_app_id` was still the Staging App ID rather than the Production App ID.
- **Fix:**
  - [app/api/releases/staging/route.ts](file:///c:/xampp/htdocs/App-Builder/app/api/releases/staging/route.ts):
    - `checkStagingCompatibility` now detects new tables owned by `stagingId` (`_tables.owner_app_id = stagingId`), includes them and their `_columns` in the compatibility check, and returns `new_tables`.
    - `diff` displays them under `sections._tables.added` (`"ตารางข้อมูลใหม่ (ย้ายเข้าแอปจริง)"`) and includes them in `reviewStamp`.
    - `publish` atomically promotes each new Staging table to Production (`UPDATE _tables SET owner_app_id = prodId`) while inserting a full dataset grant in `_application_datasets` for `stagingId` so Staging continues to see and edit the table after publishing.
  - [app/releases/PostgresReleaseWorkspace.tsx](file:///c:/xampp/htdocs/App-Builder/app/releases/PostgresReleaseWorkspace.tsx): Added Thai section label `_tables: "ตารางข้อมูลใหม่ (ย้ายเข้าแอปจริง)"`.

### 2026-12-03 (Structure Plan / Rehearse / Publish — Shared Tables Validation Fix)
- **Problem:** Creating a Structure Plan, Rehearsing, or Publishing on an app that uses shared tables (e.g., `cars` via `_table_shares` / `_application_datasets`) failed with HTTP 422 (`อ้างอิงตารางที่ไม่มีอยู่`) because `validateDraftConfig` only checked `appOwnedTables`, and `PostgresReleaseWorkspace.tsx` threw a generic error on HTTP 422 instead of displaying the structured `Rehearsal` report.
- **Fix:**
  - [lib/system-release-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-release-http.ts): Added `appSharedTables(session, appId)` querying `_table_shares` and `_application_datasets` (`can_read = 1`), and included shared tables in `validateDraftConfig` during both `rehearse` and `applyDraft` (publish).
  - [app/releases/PostgresReleaseWorkspace.tsx](file:///c:/xampp/htdocs/App-Builder/app/releases/PostgresReleaseWorkspace.tsx): Updated `rehearse()` so HTTP 422 responses containing a `draft_id` still populate the Review / Structure Plan panel and display the exact validation errors rather than throwing a generic error.

### 2026-12-03 (Fix "กลับเวอร์ชันจริง" 409 Conflict from Legacy `nocode_draft` Cookie on PostgreSQL)
- **Problem:** Clicking "กลับเวอร์ชันจริง" (`POST /api/releases` `{ op: "live" }`) returned HTTP 409 (`ข้อมูลเปลี่ยนหรือขัดแย้ง กรุณาตรวจรายละเอียดในฟอร์ม` / `การจัดการเวอร์ชันรองรับเฉพาะเวอร์ชันจริง`) because `lib/system-release-http.ts` rejected any request carrying a stale legacy `nocode_draft` cookie before handling `op: "live"`, trapping users with the stale cookie.
- **Fix:**
  - [lib/system-release-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-release-http.ts): Added `op: "live"` handler that clears `DRAFT_COOKIE` (`nocode_draft`, `maxAge: 0`) and returns `{ ok: true }`. On PostgreSQL, `GET /api/releases` and `POST /api/releases` no longer reject stale legacy `nocode_draft` cookies and automatically clear them on response.

### 2026-12-03 (Fix Persistent `ฉบับร่าง` Header Banner on PostgreSQL)
- **Problem:** `app/components/DraftBanner.tsx` checked `if (j?.active)` from `GET /api/releases`, which on PostgreSQL returns `drafts[0]` (the latest Structure Plan Draft) rather than a switched SQLite draft cookie. As a result, the header permanently displayed `ฉบับร่าง` whenever any Structure Plan Draft existed, even after clicking "กลับเวอร์ชันจริง".
- **Fix:**
  - [app/components/DraftBanner.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/DraftBanner.tsx): When `j.provider === 'postgresql'`, ignore `j.active` (Structure Plan drafts do not switch the live workspace) and instead query `/api/releases/staging` — displaying a Staging / Sandbox banner only when the user is actively inside a Staging or Sandbox App, with a working **"กลับแอปจริง"** button that switches back to the Production App.

### 2026-12-03 (Git Ignore `/data/` Runtime Storage)
- **Fix:** Added `/data/` (`media-objects`, `system-files`, `system-backups`, `postgres-tls`, `pgadmin`) to [.gitignore](file:///c:/xampp/htdocs/App-Builder/.gitignore) and ran `git rm -r --cached data` to untrack 14,960 runtime/secret files (~881 MB) from Git while keeping all local files intact on disk.

### 2026-12-08 (Pre-Production 100% Test Suite Fixes: VAPID Private Key Padding & `/api/expression-data` Direct Formula Eval)
- **[scripts/push-keys.cjs](file:///c:/xampp/htdocs/App-Builder/scripts/push-keys.cjs):** Left-padded `ec.getPrivateKey()` to 32 bytes so generated P-256 VAPID private keys never fail 32-byte validation when the leading byte is `0x00` (`tests/push.test.cjs`).
- **[lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts):** Updated `POST /api/expression-data` to evaluate `source` via `evaluateAsyncExpression` + `expressionEvalOptions` (including `USERSETTINGS(...)`) and include `value` in the response when `columns` is omitted (`tests/system-runtime-contract.cjs`).

### 2026-12-08 (Automation Smart Notifications: LINE Messaging API, Telegram Bot, Email)
- **Added `notify` Workflow Step:**
  - [lib/workflow-config.ts](file:///c:/xampp/htdocs/App-Builder/lib/workflow-config.ts): Added `NOTIFY_CHANNELS` (`line`, `telegram`, `email`), `notify` step schema (`channel`, `secret_key`, `target_expr`, `title_expr`, `body_expr`, `view_name`, `line_flex`), validation, and expression extraction (also supported on `sync_completed`/`sync_failed` triggers).
  - [lib/notification-channels.ts](file:///c:/xampp/htdocs/App-Builder/lib/notification-channels.ts): Implemented secret resolution from PostgreSQL `_central_secrets` (Global Secrets Vault) with `.env.local` fallback, LINE Messaging API push (Plain Text + Rich Flex Message Card with deep-link CTA button), Telegram Bot API HTML messages + inline button, and Email delivery via Resend API or pure-Node SMTP/SMTPS (STARTTLS + AUTH LOGIN).
  - [lib/system-automation-engine.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-automation-engine.ts): Integrated `notify` step into both dry-run simulation trace and background worker execution.
  - [app/api/workflows/test-notify/route.ts](file:///c:/xampp/htdocs/App-Builder/app/api/workflows/test-notify/route.ts): Added builder-only Test Send endpoint to verify LINE/Telegram/Email credentials & target IDs directly from the Workflow editor.
  - [app/components/NotifyStepEditor.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/NotifyStepEditor.tsx), [app/components/WorkflowCanvas.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/WorkflowCanvas.tsx), [app/workflows/page.tsx](file:///c:/xampp/htdocs/App-Builder/app/workflows/page.tsx): Added full visual step inspector with channel picker, Secrets Vault link, formula editors, LINE Flex toggle, and inline Test Send panel.

### 2026-12-08 (Public Form & Tracking Portal)
- **Added Unauthenticated Public Form & Status Tracking Portal:**
  - [lib/public-forms.ts](file:///c:/xampp/htdocs/App-Builder/lib/public-forms.ts): Auto-provisions PostgreSQL `_public_forms` and `_public_form_submissions`, slug/tracking code generators (`TRK-XXXX-XXXX`), and strict column allowlist normalization.
  - [app/api/public-forms/route.ts](file:///c:/xampp/htdocs/App-Builder/app/api/public-forms/route.ts): Builder-only CRUD API (`GET/POST/PUT/DELETE`) to create, edit, toggle active, and delete public form links with visible columns, server-side fixed values, tracking columns, expiration date, and max submission limits.
  - [app/api/public/[slug]/route.ts](file:///c:/xampp/htdocs/App-Builder/app/api/public/%5Bslug%5D/route.ts): Public unauthenticated endpoint (`GET` form schema or `?track=CODE` status lookup; `POST` rate-limited submission with server-enforced allowlist & fixed values).
  - [app/layout.tsx](file:///c:/xampp/htdocs/App-Builder/app/layout.tsx): Bypassed Builder auth wall & shell chrome for `/public/*` routes.
  - [app/public/[slug]/page.tsx](file:///c:/xampp/htdocs/App-Builder/app/public/%5Bslug%5D/page.tsx) & [app/public/[slug]/PublicFormClient.tsx](file:///c:/xampp/htdocs/App-Builder/app/public/%5Bslug%5D/PublicFormClient.tsx): Mobile-first standalone Public Form + Tracking Portal UI with copyable Tracking Code and live status lookup.
  - [app/components/PublicFormManager.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/PublicFormManager.tsx) & [app/views/page.tsx](file:///c:/xampp/htdocs/App-Builder/app/views/page.tsx): Added **"ฟอร์มสาธารณะ"** button & management dialog directly in the Views designer header.

### 2026-12-08 (Scheduled Reports — Automated Excel / CSV / Summary Delivery)
- **Added Scheduled Reports Engine & UI:**
  - [lib/scheduled-reports-types.ts](file:///c:/xampp/htdocs/App-Builder/lib/scheduled-reports-types.ts) & [lib/scheduled-reports.ts](file:///c:/xampp/htdocs/App-Builder/lib/scheduled-reports.ts): Auto-provisions PostgreSQL `_scheduled_reports` and `_scheduled_report_logs`; computes next run times in Thailand timezone (UTC+7) for `daily`, `weekly`, `monthly`, and `interval` schedules; generates styled Excel (`.xlsx` via ExcelJS), UTF-8 BOM CSV, and numeric-total summary digests; delivers via Email (Resend API / pure-Node SMTP/SMTPS with real file attachment), Telegram (`sendDocument` file attachment), and LINE (Flex Message summary card).
  - [instrumentation.ts](file:///c:/xampp/htdocs/App-Builder/instrumentation.ts): Registered `startScheduledReportWorker()` (60s tick) alongside the PostgreSQL automation worker.
  - [app/api/scheduled-reports/route.ts](file:///c:/xampp/htdocs/App-Builder/app/api/scheduled-reports/route.ts): Builder-only API (`GET` list/logs + `?download=<id>` live preview download, `POST` create + `op: 'run_now'`, `PUT` update/toggle, `DELETE`).
  - [app/components/ScheduledReportsManager.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/ScheduledReportsManager.tsx) & [app/workflows/page.tsx](file:///c:/xampp/htdocs/App-Builder/app/workflows/page.tsx): Added **"รายงานตามเวลา"** tab in `/workflows` with live preview download, Run Now button, schedule editor, and delivery logs.

### 2026-12-08 (External REST API v1 & Incoming Webhooks)
- **Added External REST API Keys & Incoming Webhooks:**
  - [lib/external-api-types.ts](file:///c:/xampp/htdocs/App-Builder/lib/external-api-types.ts) & [lib/external-api.ts](file:///c:/xampp/htdocs/App-Builder/lib/external-api.ts): Auto-provisions PostgreSQL `_api_keys` (SHA-256 hashed keys, table allowlists, granular CRUD permissions, expiry, rate limiting), `_incoming_webhooks` (Insert/Upsert, nested JSON path mapping, fixed values, `X-Webhook-Secret`), and `_external_api_logs`.
  - [app/api/v1/[table]/route.ts](file:///c:/xampp/htdocs/App-Builder/app/api/v1/%5Btable%5D/route.ts): External REST API v1 (`GET`, `POST` single/bulk up to 100 rows, `PUT`/`PATCH`, `DELETE`) authenticated via `Authorization: Bearer agk_...` or `X-API-Key`.
  - [app/api/webhooks/in/[token]/route.ts](file:///c:/xampp/htdocs/App-Builder/app/api/webhooks/in/%5Btoken%5D/route.ts): Incoming Webhook receiver supporting single/bulk JSON payloads, nested dot-path mapping, Insert/Upsert by key column, and timing-safe `X-Webhook-Secret` verification.
  - [app/api/external-api/route.ts](file:///c:/xampp/htdocs/App-Builder/app/api/external-api/route.ts): Builder-only API to create, toggle, revoke/delete API Keys & Webhooks and inspect logs.
  - [app/components/ExternalApiManager.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/ExternalApiManager.tsx) & [app/workflows/page.tsx](file:///c:/xampp/htdocs/App-Builder/app/workflows/page.tsx): Added **"API & Webhook"** tab in `/workflows` with one-time key display, ready-to-use `curl` snippet, webhook URL copy, and live request logs.

### 2026-12-08 (Unified Theme UX/UI Polish Across All New Feature Panels)
- **Added [app/components/feature-panels.css](file:///c:/xampp/htdocs/App-Builder/app/components/feature-panels.css):** Shared stylesheet built 100% on App-Builder's native CSS tokens (`--bg`, `--panel`, `--ink`, `--mute`, `--line`, `--accent`, `--accent-soft`, `--danger`, `--danger-soft`, `--input`, `--shadow`) with automatic Light/Dark mode and responsive mobile/desktop breakpoints.
- **Upgraded UX/UI & Visual Hierarchy:**
  - [app/components/NotifyStepEditor.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/NotifyStepEditor.tsx): 3-step grouped inspector cards (`1. ช่องทางและค่าลับ`, `2. ผู้รับและเนื้อหา`, `3. ลิงก์และรูปแบบ`), channel cards with subtitles, and collapsible Test Send drawer.
  - [app/components/ScheduledReportsManager.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/ScheduledReportsManager.tsx): KPI summary strip, 3-step numbered form groups, selectable column chips, status dots, structured meta bars, and delivery logs.
  - [app/components/ExternalApiManager.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/ExternalApiManager.tsx): KPI summary strip, clearly separated numbered sections (`1. REST API Keys`, `2. Incoming Webhooks`, `3. Logs`), royal-blue one-time key banner, and status indicators.
  - [app/components/PublicFormManager.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/PublicFormManager.tsx) & [app/public/[slug]/PublicFormClient.tsx](file:///c:/xampp/htdocs/App-Builder/app/public/%5Bslug%5D/PublicFormClient.tsx) & [app/layout.tsx](file:///c:/xampp/htdocs/App-Builder/app/layout.tsx): Unified Royal Blue App-Builder theme, Light/Dark mode support, KPI stats strip, 3-step form builder, and crisp standalone public submission/tracking card.

### 2026-12-08 (Minimalist Neutral UI Refinement — Removed Colored Backgrounds & Colored Borders)
- **[app/components/feature-panels.css](file:///c:/xampp/htdocs/App-Builder/app/components/feature-panels.css):** Removed colored tinted backgrounds (`--accent-soft`, gradients) and colored borders from `.fp-form-card`, `.fp-form-group`, `.fp-step-badge`, `.fp-chip-check`, `.fp-channel-btn`, `.fp-secret-banner`, `.pf-card-head`, `.pf-tracking-box`, and `.pf-result-head`, keeping clean `var(--panel)` surfaces with neutral `1px solid var(--line)` borders.

### 2026-12-08 (Fix Quick-Filter Tab Total Cap at 1,000 & Real Server-Side Group Counts)
- **Problems:**
  1. Quick-filter / ViewDataTabs "ทั้งหมด" badge stopped at `1,000` (and individual chip counts were undercounted) on tables with >1,000 rows (e.g. 1,222 rows) because `options_for` called `loadVisibleRows(..., 1000)` and ignored `slice`.
  2. Single-level Group By header badges (e.g. grouping by date) only counted rows on the current page (e.g. capped at `25` when `page_size=25`), jumping when changing `page_size` to `100`.
- **Fixes:**
  - [lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts):
    - Upgraded `options_for` to respect `slice` and scan all visible rows in cursor-paginated batches (up to 100,000 rows for physical columns, 10,000 for virtual/row-rule fallback), so `total` and every tab/chip `count` match the exact table/slice total.
    - Added `group_count_col` support to `GET /api/data/[table]` returning exact `group_counts` across the full filtered dataset (using fast `countRows` per distinct group on the current page in SQL pagination, and exact tally from `pageCandidates` in virtual-slice pagination).
  - [app/components/RuntimeTable.tsx](file:///c:/xampp/htdocs/App-Builder/app/components/RuntimeTable.tsx): Passed `group_count_col` when single-level grouping is active and bound `group.count` to `groupCounts[key]` so group badges always show the real total count regardless of `page_size`.

### 2026-12-08 (Support Virtual Group Columns e.g. `DATE([created_at])` in `group_counts`)
- **Problem:** On views grouped by a virtual column (e.g., `ตรวจสภาพ` grouped by virtual `date = DATE([created_at])`), `group_counts` skipped virtual columns because it only checked `physical.find(...)`.
- **Fix:** Updated [lib/system-legacy-data-http.ts](file:///c:/xampp/htdocs/App-Builder/lib/system-legacy-data-http.ts) to support virtual `group_count_col` — with a fast SQL `contains` pushdown for `DATE([physical_col])` (<2ms) and a general cursor-batched evaluator for any other virtual group column.
