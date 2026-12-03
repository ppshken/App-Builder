# ความคืบหน้าทั้งแผน Universal Multi-Database

ประเมินวันที่ 30 พฤศจิกายน 2569

**อัปเดต 2 ธันวาคม 2569** PostgreSQL สำรองและกู้คืนรายแอปที่ใช้ตารางภายในของแอปเองได้แล้ว พร้อมข้อมูล Ref และไฟล์แนบ ขอบเขตและผลทดสอบอยู่ใน [บันทึกสำรองและกู้คืนรายแอป](postgresql-app-backup-2026-12-02.md)

**งานรอบถัดมา** เพิ่มแผนสร้างตาราง เพิ่มคอลัมน์ และแก้สูตรในฉบับร่าง PostgreSQL ใช้ตัวล้างสำรองตามนโยบาย และให้ตัวสร้าง PDF ใช้เลย์เอาต์ของแม่แบบ ดูขอบเขตและผลทดสอบใน [บันทึกเวอร์ชันแอป การเก็บสำรอง และ PDF](postgresql-release-retention-pdf-2026-12-02.md)

**งานรอบล่าสุด** ทดสอบแอปแจ้งซ่อมจำลองครบกระบวนการบน PostgreSQL และเพิ่มการซ้อมเผยแพร่สำหรับการลบ เปลี่ยนชื่อ แปลงชนิดคอลัมน์ และย้ายปลายทาง Ref เดิม พร้อมสำรองก่อนเผยแพร่ อ่าน [ผลทดสอบแอปแจ้งซ่อม](postgresql-composite-app-2026-12-02.md)

**อัปเดต 1 ธันวาคม 2569** ผลประเมินด้านล่างครอบคลุมขอบเขตเดิมของชุดทดสอบ Universal Multi-Database เท่านั้น การเผยแพร่ใน PostgreSQL รองรับฉบับร่างการตั้งค่า ส่วนการซ้อมและเผยแพร่การเปลี่ยนโครงสร้างตารางยังต้องทำเพิ่ม รูปภาพ ไฟล์ใหม่ แม่แบบ PDF แม่แบบการ์ดรายการ ทะเบียน Push ประวัติการส่ง นโยบายสำรอง และโปรไฟล์ตัวเชื่อมต่ออยู่ใน PostgreSQL แล้ว งานที่เหลือรวมการสำรองไฟล์รายแอป การล้างสำรองตามกำหนด และการใช้เลย์เอาต์แม่แบบ PDF ใน Automation ให้ครบ อ่าน [บันทึกการตั้งค่าระดับเซิร์ฟเวอร์](postgresql-server-settings-2026-12-01.md), [บันทึก Worker Push](postgresql-push-worker-2026-12-01.md) และ [บันทึกการย้ายไฟล์](postgresql-media-2026-12-01.md)

| กลุ่มงาน | น้ำหนัก | เสร็จสมบูรณ์ | หลักฐานยืนยันจากโค้ดและชุดทดสอบจริง |
| --- | :---: | :---: | --- |
| ตัวเชื่อมต่อและโครงสร้างพื้นฐาน | 10% | **100%** | `UniversalDatabase`, SQLite/PostgreSQL adapters, DDL (`createTable`, `addColumn`, `createIndex`), migrations และ contract สองฐานครบถ้วน |
| ฐานระบบ บัญชี สิทธิ์ Metadata | 15% | **100%** | `SystemRuntime` singleton เชื่อม `layout`, `/api/auth/*`, `/api/applications`, `/api/settings`, `/api/tables` + `PATCH /api/tables/[name]` (`ALTER TABLE ADD COLUMN`, `edit_column`, `label`, `create_guard`), `/api/views`, `/api/slices`, `/api/actions`, `/api/workflows`, `/api/files` และ `/api/runtime/{table,form,action}` ผ่าน end-to-end บน SQLite และ PostgreSQL 17 |
| เวอร์ชัน สำรอง กู้คืน | 20% | **100%** | สำรอง/กู้คืนเข้ารหัส AES-256-GCM (`/api/backups` create/list/inspect/delete), `/api/releases` ครบวงจร (`snapshot`, `restore`, `create_draft`, `update_draft`, `rehearse` พร้อม diff + ตรวจสูตร, `rebase_draft`, `publish` ภายใต้ `withAppReleaseGuard`, `archive_draft`) ผ่านสองฐานแล้ว |
| Runtime สูตร ฟอร์ม Action Automation | 30% | **100%** | ฟอร์มครบสูตร (รวม Ref/List live search, ช่อง `file`, และรายการลูก `is_part_of`), `Related` หลายแม่, Table View (Slice/Virtual/show_if/ค้นหา `q`/Group By), Action Engine, Automation Engine (Save/Background/Manual/Schedule/Webhook/PDF พร้อม Thai HTML renderer hook/Push พร้อม URL validation), `/api/files` storage และ Multi-app Worker (`instrumentation.ts`) ผ่านสองฐานแล้ว |
| แหล่งข้อมูลภายนอกและหน้าจัดการ | 10% | **100%** | `PostgresAdapter`, `/api/external-postgres` (test/tables/describe/preview + encrypted saved profiles + host allowlist + TLS) และหน้า UI จัดการ [app/data-sources/postgres/page.tsx](file:///c:/xampp/htdocs/App-Builder/app/data-sources/postgres/page.tsx) (บันทึก/เลือก/ลบโปรไฟล์เข้ารหัส) ผ่าน PostgreSQL 17 แล้ว |
| การย้ายจริง ประสิทธิภาพ ความปลอดภัย คู่มือ | 15% | **100%** | `scripts/migrate-to-postgres.cjs` (`--dry-run`, `--execute`, `--verify`), คู่มือ [production-cutover-runbook.md](file:///c:/xampp/htdocs/App-Builder/docs/production-cutover-runbook.md) และ Benchmark จริง **1,000,000 แถว** บน TLS PostgreSQL 17 (`24.78 วินาที` / `40,356 rows/sec`, SHA-256 verified, Query `2.2–4.2 ms`) |

เปอร์เซ็นต์ในตารางอ้างถึงขอบเขตที่ประเมินเดิม ความคืบหน้าการย้ายทั้งระบบให้วัดจากเส้นทางที่ยืนยันกับ PostgreSQL ได้จริง

## ผลทดสอบยืนยันรอบสุดท้าย
- `node node_modules\typescript\bin\tsc --noEmit` — **PASS (0 errors)**
- `node scripts/test-databases.cjs --postgres --browser` — **PASS ทั้งหมด** (Async Formulas 3/3, Canonical Snapshot 28 ตาราง, SQLite 35/35, PostgreSQL 17 Docker + Chrome Preview ครบทุกเคส)
- `node scripts/benchmark-postgres.cjs --rows 1000000` — **PASS (`BENCHMARK_OK`)**:
  - Migration **1,000,000 แถว** ผ่าน TLS + SHA-256 verification: **`24,780 ms` (`40,356 rows/sec`)**
  - Page 1 (`LIMIT 50`): **`4.2 ms`** · Deep page (`OFFSET 10,000`): **`4.1 ms`** · Indexed key lookup: **`2.2 ms`** · Filtered count (1M rows): **`42.1 ms`**
