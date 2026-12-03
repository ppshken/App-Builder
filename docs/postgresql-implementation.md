# ความคืบหน้าการเพิ่มแหล่งข้อมูล PostgreSQL

## สถาปัตยกรรมที่ตรวจพบ

ระบบหลักใช้ better-sqlite3 แบบ synchronous ส่วนสูตร สิทธิ์ และ Action หลายจุดรับรหัสแถวตัวเลข การเชื่อม REST เดิมผ่าน `lib/data-source-registry.ts` ไม่ใช่ตัวดำเนินการ CRUD PostgreSQL โดยตรง จึงยังไม่ควรลงทะเบียน PostgreSQL ให้ Runtime เลือกจนเชื่อมสิทธิ์และตัวระบุแถวครบ

## ส่วนที่เพิ่มแล้ว

- Driver `pg` และชนิดข้อมูล TypeScript
- `lib/postgres-adapter.ts`: Pool จำกัด 4 connection, TLS ตรวจใบรับรอง, connection/query timeout, ตรวจการเชื่อมต่อ, สำรวจตาราง/วิว/วิวแบบ materialized ไม่เกิน 1,000 รายการ, อ่านแบบแบ่งหน้า และ transaction พร้อมคืน connection
- `lib/postgres-query.ts`: ตรวจชื่อคอลัมน์กับ metadata, quote identifiers, bind ค่าค้นหา, จำกัดหน้าละ 1,000 แถว และเรียงลำดับเสริมด้วย primary key
- ตัวระบุแถวรองรับคีย์ผสม UUID และ bigint แบบ string โดยไม่แปลงเป็นตัวเลขที่สูญเสียความแม่นยำ
- `lib/postgres-secrets.ts`: AES-256-GCM ผูก credential กับแอปและ connection ป้องกันย้าย ciphertext ข้ามขอบเขต

ส่วนเหล่านี้เป็นชั้นภายใน ยังไม่มี API หรือเมนูที่เปิดใช้งาน PostgreSQL จริง และยังไม่แทนที่ SQLite หรือ REST เดิม

## ข้อจำกัดที่ยังต้องทำก่อนเปิดใช้

1. จัดเก็บ Connection ผ่าน API ที่ตรวจสิทธิ์ Builder และจัดการกุญแจเข้ารหัสของเซิร์ฟเวอร์
2. ตรวจ DNS และกำหนดปลายทางเครือข่ายอย่างรัดกุมก่อนเชื่อมต่อจริง รายการ hostname ที่อนุญาตใน adapter ยังไม่ใช่นโยบาย SSRF ที่ครบถ้วน
3. สำรวจคอลัมน์ primary key, foreign key และ index พร้อมนำเข้า metadata และ UI
4. เชื่อม CRUD, สิทธิ์ระดับแถว, validation, audit, Action และ Automation โดยใช้ semantics เดิม
5. รองรับตัวระบุแถวแบบใหม่ตลอด Runtime พร้อม concurrency และ idempotency
6. เพิ่มชุดทดสอบ integration/E2E และวัดประสิทธิภาพจริงก่อนเปิดใช้งาน

## วิธีทดสอบชั้นภายใน

```powershell
node node_modules/typescript/bin/tsc --target ES2022 --module commonjs --moduleResolution node --esModuleInterop --skipLibCheck --strict --outDir .test-build lib/postgres-query.ts lib/postgres-adapter.ts lib/postgres-secrets.ts
node --test tests/postgres-query.test.cjs
```

## ผลทดสอบ PostgreSQL จริง วันที่ 27 พฤศจิกายน 2569

หลังเปิด Docker Desktop ได้ทดสอบด้วย PostgreSQL 17 ใน container ชั่วคราว ใช้พื้นที่ข้อมูลแบบ tmpfs รหัสผ่านสุ่ม และใบรับรอง TLS สำหรับการทดสอบ ไม่มีการ mount ข้อมูลจริง และลบ container หลังจบ

เรียกซ้ำได้ด้วย `node scripts/test-postgres.cjs` หลัง compile ตามคำสั่งข้างต้น

ผลทดสอบผ่าน 7 กลุ่ม:

- เชื่อมต่อ TLS โดยตรวจใบรับรอง
- สำรวจตาราง วิว และ materialized view
- สำรวจคอลัมน์ ชนิดข้อมูลจริง คีย์หลัก/คีย์อ้างอิงแบบหลายคอลัมน์ และสถานะวิวอ่านอย่างเดียว
- อ่านด้วย parameter พร้อมรักษา bigint และ numeric โดยไม่สูญเสียความแม่นยำ
- rollback รักษาข้อมูลเดิม และคืน connection หลังล้มเหลวซ้ำเกินจำนวน pool
- ปฏิเสธใบรับรองที่ไม่เชื่อถือ
- ปฏิเสธ hostname ที่ไม่อยู่ในรายการอนุญาต

รอบล่าสุดใช้เวลารวม 1,348 ms รวมเริ่มและเตรียมฐานข้อมูลทดสอบ ตัวเลขนี้ไม่ใช่ benchmark การโหลดข้อมูลจำนวนมาก Unit tests อีก 5 ข้อผ่าน ส่วน Runtime CRUD/สิทธิ์/Action และ E2E ยังไม่ได้เชื่อมต่อ จึงยังไม่ถือว่าแผนทั้งหมดเสร็จ ไม่มีการเปลี่ยนฐานข้อมูลจริงหรือ deploy
