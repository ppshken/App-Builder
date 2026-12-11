# รายงานบัค App Builder

หลักฐานจากข้อมูลสังเคราะห์และฐานข้อมูลทดสอบแยก (SQLite in-memory และ PostgreSQL 17 แบบชั่วคราว) ไม่แตะข้อมูลหรือการ Deploy บน Production

## แก้ไขและยืนยันด้วย Regression แล้ว

| รหัส | ระดับ | แอป/โมดูล | สาเหตุที่ยืนยันได้ | ไฟล์ที่แก้ไข | หลักฐานก่อน → หลังแก้ | สถานะ |
| --- | --- | --- | --- | --- | --- | --- |
| OBS-01 | P1 (ยืนยันเป็นบัคจริง) | ถอนสิทธิ์ตารางร่วม (`_table_shares` / `_application_datasets` / Identity Cache) | 1) `SystemRequestIdentity` แคชสิทธิ์ใน `serverCache.identity` นาน 15 วินาที แต่ `invalidateCachesForPhysicalTables` ไม่ได้ล้าง `identity` เมื่อแก้ `_table_shares`, `_application_datasets`, `_table_overlays`, `_application_members`, `_role_*` และ `database-sqlite.ts` ไม่ได้เรียกตัวล้างแคชหลัง write 2) `sharedTablesPost` (`op=disconnect` และ `op=share` เมื่อ `read=false`) ลบเฉพาะ `_table_shares` / `_table_overlays` โดยไม่ล้าง `_application_datasets` ทำให้ `systemApplicationScope` เลิก cap สิทธิ์หลัง disconnect | [lib/server-cache.ts](../../lib/server-cache.ts), [lib/database-sqlite.ts](../../lib/database-sqlite.ts), [lib/system-platform-http.ts](../../lib/system-platform-http.ts) | ก่อนแก้: บัญชีจำลองที่ล็อกอินค้างไว้ยังได้ `read=true` และอ่าน View ได้หลัง `disconnect` / ลบ `_table_shares` → หลังแก้: `tests/qa-regressions.test.cjs` (OBS-01) และ `tests/system-request-identity-contract.cjs` ผ่านทันที (`read=false`, View API ตอบ `403`) | **PASS** |
| QA-01 | P1 | Builder Schema (`createSystemTable` / `updateSystemTable`), TC-013 | ไม่มีการตรวจกราฟ dependency ของ Virtual Column ก่อนสร้าง/แก้ไขคอลัมน์ ทำให้สูตรวนซ้ำ `a=[b]+1, b=[c]+1, c=[a]+1` ถูกบันทึกด้วย HTTP 201 | [lib/columns.ts](../../lib/columns.ts) (`assertNoVirtualFormulaCycle`), [lib/system-builder-metadata.ts](../../lib/system-builder-metadata.ts) | ก่อนแก้: `POST /api/tables` ตอบ `201` สร้างตารางสำเร็จ → หลังแก้: ปฏิเสธด้วย HTTP `400` พร้อมระบุชื่อคอลัมน์ในวงจร (ทั้งในตารางเดียวกันและข้ามตารางผ่าน `table[col]`/`[ref].[col]`), ไม่มีตาราง/คอลัมน์/View ค้าง, ชุด 5 แอป PostgreSQL `TC-013` เปลี่ยนจาก `FAIL` เป็นปฏิเสธวงจรและไม่สร้างตาราง | **PASS** |
| QA-02 | P1 | Universal Runtime Form (`Valid_If` ของ Ref), TC-014/018 | `database-sqlite.ts` ไม่ได้ล้าง `serverCache.schema` หลังอัปเดต `_columns` ทำให้การเปิดฟอร์มใหม่หลังแก้ `valid_if = LIST("3")` อ่าน schema เก่าจากแคชและคืนตัวเลือก Ref ทั้งหมด `[1, 3]` แทน `[3]` | [lib/database-sqlite.ts](../../lib/database-sqlite.ts), [lib/server-cache.ts](../../lib/server-cache.ts) | ก่อนแก้: `system-table-page-contract.cjs:127` คืน `[1, 3]` → หลังแก้: `system-table-page-contract.cjs` ผ่านครบ 100% และ `tests/qa-regressions.test.cjs` (QA-02) ผ่านทั้งฟอร์มใหม่, ฟอร์มแก้ไข, ค้นหา Ref (`q=First` ได้ `[]`), และการส่งค่าต้องห้ามตรงผ่าน API (`422`) | **PASS** |
| QA-03 | P2 | Expression API (`POST /api/expression-data`), TC-009/015/016 | `parseExpression` โยน `Error` ทั่วไป (ไม่ใช่ `AuthError`) จึงถูก `authFailure()` กลบเป็น `"ทำรายการไม่ได้ กรุณาลองใหม่"` ทั้งหมด และกรณี Ref หลายช่วง (`[a].[b].[c]`) ยังไม่ได้ระบุข้อความเฉพาะ | [lib/expression.ts](../../lib/expression.ts) (`FormulaError` + ข้อความ Ref หลายช่วง), [lib/system-legacy-data-http.ts](../../lib/system-legacy-data-http.ts) | ก่อนแก้: `LOOKUP()`, `AVERAGE()`, `[a].[b].[c]` คืน `"ทำรายการไม่ได้ กรุณาลองใหม่"` → หลังแก้: คืน HTTP `400` พร้อมสาเหตุและตำแหน่ง `(ตำแหน่ง X)` ชัดเจน ขณะที่ข้อผิดพลาดภายในยังคงข้อความทั่วไปและ log รายละเอียดไว้เฉพาะฝั่งเซิร์ฟเวอร์ | **PASS** |

*หมายเหตุเพิ่มเติม:* การแก้การล้างแคชใน `lib/database-sqlite.ts` ทำให้ **OBS-04** (`system-runtime-contract.cjs:92` บน SQLite Singleton) ผ่านไปด้วยในการรัน `database-core.test.cjs` รอบนี้

## ผลไม่ผ่านที่ยังเปิดอยู่ (นอกขอบเขตรอบนี้)

| รหัส | โมดูล | หลักฐานและคำถามที่ยังเปิด |
| --- | --- | --- |
| OBS-02 | Login / ประวัติ | Contract SQLite และ PostgreSQL คาดว่า `error_detail` ว่างสำหรับเหตุการณ์ login แต่พบข้อความความล้มเหลวแบบทั่วไป (`system-login-contract.cjs:64`) ควรยืนยันข้อกำหนด audit log ปัจจุบัน |
| OBS-03 | Action และ Automation | จำลอง Action แบบกลุ่มบน SQLite คาด `ok:false` แต่ได้ `true` (`system-action-contract.cjs:57`) ส่วน save-time Automation บน Universal Form คาด HTTP 201 แต่ได้ 409 (`system-automation-contract.cjs:63`) |
| OBS-05 | Cache | Unit test (`runtime-cache.test.cjs:39`) คาดว่ารายการหมดอายุที่ 15 วินาที แต่ logic ปัจจุบันตั้ง fresh 60 วินาทีและหมดอายุ 300 วินาที |
| OBS-06 | App Settings SQLite | ชุด HTTP API (`settings-api.test.cjs:5`) คาด shape เดิม แต่พบค่า `appearance` เพิ่มในผลตอบกลับ |
