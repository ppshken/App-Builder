# วิธีรันชุดทดสอบซ้ำ

รันจาก checkout แยกที่ไม่มีไฟล์ตั้งค่า Production ต้องมี Node.js, Docker ที่รัน PostgreSQL 17 ได้ และ Edge หรือช่องเบราว์เซอร์ที่ Playwright รองรับ `NOCODE_BROWSER_CHANNEL` ใช้เลือกช่องเบราว์เซอร์สำหรับ Runtime ได้

| งาน | คำสั่ง |
| --- | --- |
| ชุดหลักและสูตร | `node scripts/test.cjs` |
| เฉพาะสูตร หลังคอมไพล์ด้วยชุดหลัก | `node --test tests/expression.test.cjs tests/formula-performance.test.cjs tests/related-expression.test.cjs` |
| Regression เฉพาะจุด (OBS-01, QA-01, QA-02, QA-03) หลังคอมไพล์ `.test-build` | `node --test tests/qa-regressions.test.cjs` |
| ฐานข้อมูลและ Browser Integration | `node scripts/test-databases.cjs --postgres --browser` |
| บิลด์สำหรับ E2E | `npm.cmd run build` |
| E2E แอปแจ้งซ่อมและ Staging เดิม | `node scripts/test-composite-postgres.cjs` |
| E2E ห้าแอป | `node scripts/test-composite-postgres.cjs --functional` |
| รันกรณีใดกรณีหนึ่ง | `node scripts/test-composite-postgres.cjs --functional TC-011` |
| Benchmark ข้อมูล 100,000 แถว | `node scripts/benchmark-postgres.cjs --rows 100000` |

ตั้ง `BUILDER_QA_RESULTS` ให้ชี้ไฟล์ JSON ที่จะบันทึกหลักฐาน แล้วรัน `node scripts/builder-functional-report.cjs <ไฟล์ JSON>` เพื่ออัปเดตตารางผลและสรุปจำนวน รายงานบัคและ Performance ต้องอัปเดตจากหลักฐานจริงแยกตามชุด

คำสั่งทดสอบย่อยจะยังสร้าง fixture ทั้งห้าแอปเพื่อให้บริบทเหมือนการรันรวม กรณีเกี่ยวกับ HTTP, Browser และ SQL ใช้ Engine และฐานข้อมูลจริงของชุดทดสอบ
