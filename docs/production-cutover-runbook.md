# คู่มือการย้ายระบบ (Cutover) และย้อนกลับ (Rollback): SQLite → PostgreSQL

อัปเดตเมื่อ 30 พฤศจิกายน 2569

## หลักความปลอดภัยสำคัญ

1. **หยุดการเขียนชั่วคราวระหว่างย้าย (Maintenance Window)**: ปิดการรับคำขอเขียนก่อนรัน `--execute` เพื่อให้ข้อมูลต้นทางและปลายทางตรงกันทุกแถว
2. **ห้ามลบหรือแก้ฐาน SQLite ต้นทาง**: สคริปต์ย้ายอ่านจาก SQLite เท่านั้น ไฟล์ `data.db` เดิมยังคงเป็นหลักฐานสำรอง
3. **กติกา Rollback หลังมีข้อมูลใหม่**:
   - หากพบปัญหาก่อนเปิดให้ผู้ใช้เขียนข้อมูลบน PostgreSQL สามารถสลับ `SYSTEM_DB_PROVIDER=sqlite` กลับได้ทันที
   - **หากมีข้อมูลใหม่ถูกเขียนลง PostgreSQL แล้ว ห้ามสลับกลับไปใช้ SQLite เดิมโดยทิ้งข้อมูลใหม่เด็ดขาด** ต้องแก้ปัญหาบน PostgreSQL หรือส่งออกข้อมูลใหม่มารวมก่อนเสมอ

## ตัวแปรสภาพแวดล้อมสำหรับโหมด PostgreSQL

| ตัวแปร | จำเป็น | คำอธิบาย |
| --- | :---: | --- |
| `SYSTEM_DB_PROVIDER` | ใช่ | กำหนดเป็น `postgresql` (ค่าเริ่มต้นคือ `sqlite`) |
| `SYSTEM_DATABASE_URL` | ใช่ | URL เชื่อมต่อ PostgreSQL โดยห้ามใส่ query options เพื่อลดระดับ TLS |
| `SYSTEM_DATABASE_APPROVED_HOSTS` | ใช่ | รายชื่อโฮสต์ที่อนุญาต คั่นด้วย `,` (เช่น `db.internal.local`) |
| `SYSTEM_DATABASE_CA_FILE` หรือ `SYSTEM_DATABASE_CA` | แนะนำ | ใบรับรอง CA สำหรับตรวจสอบ TLS ของเซิร์ฟเวอร์ PostgreSQL |
| `SYSTEM_DATABASE_SCHEMA` | ไม่บังคับ | ชื่อ schema ปลายทาง (ค่าเริ่มต้น `public`) |
| `SYSTEM_BACKUP_DIR` | แนะนำ | โฟลเดอร์นอก `public` สำหรับเก็บไฟล์สำรองเข้ารหัสก่อนลบแอปและ `/api/backups` |
| `SYSTEM_BACKUP_KEY` | แนะนำ | กุญแจ AES-256 ขนาด 64 ตัวอักษร hex สำหรับเข้ารหัสไฟล์สำรอง |
| `EXTERNAL_POSTGRES_APPROVED_HOSTS` | ไม่บังคับ | รายชื่อโฮสต์ที่อนุญาตสำหรับแหล่งข้อมูลภายนอก `/api/external-postgres` |

## ขั้นตอนการย้ายจริง

### 1. เตรียมและทดสอบ (ก่อนปิดระบบ)
1. ตรวจสอบว่าฐาน PostgreSQL ปลายทางมี schema ว่าง (`CREATE SCHEMA IF NOT EXISTS ...`) และรองรับ TLS
2. คอมไพล์โมดูลทดสอบและรันชุดตรวจสอบสองฐาน:
   ```bash
   npm run test:databases
   ```
3. รัน **ซ้อมย้าย (`--dry-run`)** บน schema ว่าง สคริปต์จะตรวจสอบ foundation archive, รัน DDL, คัดลอกแถว, ตรวจ FK/checksum แล้ว **rollback อัตโนมัติ** เพื่อให้ปลายทางยังว่าง:
   ```bash
   node scripts/migrate-to-postgres.cjs --dry-run
   ```

### 2. ช่วง Maintenance Window (ย้ายจริง)
1. หยุดเซิร์ฟเวอร์แอปพลิเคชันเดิมเพื่อหยุดการเขียนลง `data.db`
2. สำรองไฟล์ `data.db` และโฟลเดอร์ `uploads/` ไว้ภายนอก
3. รันย้ายจริงพร้อมระบุ `MIGRATION_ID` ที่ไม่ซ้ำ (รองรับ idempotent retry หากการเชื่อมต่อขาดหลัง commit):
   ```bash
   MIGRATION_ID=prod-cutover-20261130 node scripts/migrate-to-postgres.cjs --execute
   ```
4. ตรวจยืนยันจำนวนแถวและลำดับ identity (`identityFloor`) ของทุกตาราง:
   ```bash
   node scripts/migrate-to-postgres.cjs --verify
   ```
   ต้องได้ `"matched": true` ทุกตาราง

### 3. เปิดใช้งานและตรวจสอบหลัง Cutover
1. ตั้งค่า `SYSTEM_DB_PROVIDER=postgresql` พร้อมตัวแปรทั้งหมดในตารางด้านบน แล้วเริ่มเซิร์ฟเวอร์ใหม่
2. ตรวจสอบการเข้าสู่ระบบ, รายการแอป, Table View, Form CRUD, Action, Automation worker และ `/api/backups`
3. สร้างไฟล์สำรองเข้ารหัสจุดเริ่มต้นบน PostgreSQL ผ่าน `POST /api/backups` และตรวจด้วย `GET /api/backups?inspect=<filename>`

## Benchmark & Performance Verification

รันสคริปต์ทดสอบความเร็วการย้ายข้อมูลและการ Query บน PostgreSQL 17 (TLS) ได้ด้วยคำสั่ง:

```bash
node scripts/benchmark-postgres.cjs --rows 25000
# หรือทดสอบระดับ 1 ล้านแถวบนเครื่อง Staging:
node scripts/benchmark-postgres.cjs --rows 1000000
```

ผลวัดจริงบน Docker PostgreSQL 17 (TLS, `1,000,000` แถว):
- **Migration Throughput (1,000,000 rows):** `24,780 ms` (**40,356 rows/sec**, SHA-256 verified = `true`)
- **Page 1 (`LIMIT 50 ORDER BY id DESC`):** `4.2 ms`
- **Deep Page (`OFFSET 10,000 LIMIT 50`):** `4.1 ms`
- **Indexed Key Lookup:** `2.2 ms`
- **Filtered Count (1M rows):** `42.1 ms`
