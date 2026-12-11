# ผลทดสอบ App Builder

| รหัส | โมดูล | คาดไว้ | ผลจริง | สถานะ | เวลา ms | บัค |
| --- | --- | --- | --- | --- | ---: | --- |
| TC-001 | CRUD | เพิ่ม อ่าน แก้ ลบ ตรวจค่าเริ่มต้น บังคับกรอก รหัสและข้อมูลที่บันทึก | Create, default, required validation, update, delete and SQL persistence verified. Duplicate action and unique rejection not covered. | PARTIAL | 79 | — |
| TC-002 | Arithmetic | ผลคูณ 450 และหลังลดราคา 405 รวมเลขติดลบ ศูนย์ และ null | 450, 405 and -1; division by zero and null not covered. | PARTIAL | 34 | — |
| TC-003 | Logic | IF, IFS, AND, OR, NOT และเงื่อนไขซ้อนให้ผลถูกต้อง | Nested IF/AND/OR/NOT and IFS passed. SWITCH and mixed types not covered. | PARTIAL | 22 | — |
| TC-004 | SELECT | สินค้า Active 70 รายการแบบไม่ซ้ำ แล้วเหลือ 69 หลังอัปเดต | 70 unique active IDs agree with SQL, then 69 after update. | PASS | 43 | — |
| TC-005 | Row context | คำสั่งซื้อสองรายการคืนเฉพาะแถวลูกของตน | Two independent order contexts correct in expression API. Form and Action context not covered. | PARTIAL | 21 | — |
| TC-006 | Nested SELECT | ชุด ID ถูกต้องสำหรับความลึก 2, 3 และ 5 รวมผลว่าง | Two-level SELECT and empty result verified; levels 3 and 5 not covered. | PARTIAL | 46 | — |
| TC-007 | Bidirectional SELECT | ดึงจากสินค้ากลับไปยังคำสั่งซื้อและไม่ปะปนแถว | Product → order items → two matching orders. Category chain and repeated cache invalidation not covered. | PARTIAL | 13 | — |
| TC-008 | Ref | ค่าปลายทางถูกต้องและสะท้อนการแก้ไข รับมือค่าว่างและรหัสผิด | Correct, blank, refreshed references verified; deletion and invalid types not covered. | PARTIAL | 44 | — |
| TC-009 | Ref chain | อ่าน Ref ข้าม 1, 2, 3, 5 และ 10 ระดับตามที่รองรับ | Two-hop syntax rejected with HTTP 400. Parser accepts one Ref hop per expression. | NOT SUPPORTED | 8 | QA-03 |
| TC-010 | Related | จำนวนรายการลูก 5 → 6 → 5 และ Inline สอดคล้อง | Related count 5 → 6 → 5; inline rendering not covered here. | PARTIAL | 103 | — |
| TC-011 | Calculation chain | ยอดรวม 337.05 และ 529.65 ยอดคงเหลือ 237.05 และ 429.65 | Expected two financial result sets through API, using dependent virtual amount; nested formulas evaluated in separate requests. | PARTIAL | 216 | — |
| TC-012 | Deep dependency | 190 → 290 เมื่อแก้ต้นทาง และตรวจความลึก 20/50 ระดับ | Nine dependent virtual columns recalculated from 190 to 290; depths 20 and 50 not run. | PARTIAL | 56 | — |
| TC-013 | Circular dependency | ปฏิเสธวงจรในและข้ามตารางโดยระบบยังตอบสนอง | Builder stored same-table cycle (HTTP 201); computed error fields: none | FAIL | 454 | QA-01 |
| TC-014 | Dynamic Valid_If | รับ Ref ของกลุ่มที่ตรงประเภทและปฏิเสธค่าที่ไม่อยู่ในตัวเลือก | Valid group accepted and cross-type Ref rejected by API. Live dropdown refresh and EnumList not covered. | PARTIAL | 114 | — |
| TC-015 | Aggregate | SUM/COUNT/AVERAGE/MIN/MAX/UNIQUE/SORT/ANY ให้ผลที่กำหนด | SUM, COUNT, MIN, MAX and ANY verified. AVERAGE rejected; UNIQUE and SORT are also absent from the function registry. | PARTIAL | 47 | — |
| TC-016 | LOOKUP | คืนราคาที่ตรงและได้ค่าว่างเมื่อไม่พบ รวมกรณีค่าซ้ำและ LOOKUP ซ้อน | LOOKUP is unsupported; equivalent ANY/SELECT returns 100 for the known key and null when missing. Duplicate and nested cases not run. | PARTIAL | 36 | — |
| TC-017 | Reactive form | คำนวณก่อนบันทึกและยกเลิกได้โดยไม่มีข้อมูลค้าง | Edge recalculated gross from 30 to 45 before Save; Cancel left no SQL row. Discount and tax inputs not covered. | PARTIAL | 1748 | — |
| TC-018 | Conditional fields | Show/Editable/Required ทำงานตามบริบทและ API บังคับสิทธิ์ | Required_If enforced by API when quantity is 9; Show_If and Editable_If matrix not covered. | PARTIAL | 39 | — |
| TC-019 | Virtual and physical | ค่าคำนวณตรงกับต้นทาง และ Virtual ไม่กลายเป็นคอลัมน์จริง | Virtual result is computed but absent from physical storage. Restart/import not covered. | PARTIAL | 46 | — |
| TC-020 | Actions | Action บันทึกค่าตามเงื่อนไขและย้อนธุรกรรมเมื่อขั้นต่อไปเสีย | Action and workflow configured through Builder APIs; action through worker exercised in TC-022. | PARTIAL | 30 | — |
| TC-021 | Bulk actions | ตรวจหลายขนาด แยกผลรายแถว และบังคับสิทธิ์ | SQLite Browser passed selection across pages, updates, audit, deduplication and version conflicts. Full size matrix and deletion not measured. | PARTIAL | — | — |
| TC-022 | Workflow | สร้างงาน รันขั้นตอน และตรวจประวัติพร้อมผลบันทึกจริง | Manual trigger, background worker, action update, history and SQL verified; retry and duplicate triggers not covered in this app. | PARTIAL | 457 | — |
| TC-023 | Data types | ภาษาไทย Emoji ทศนิยมและ null ไม่เสียค่า รวมวันและเวลา | Thai/emoji, nullable decimal and three decimal places survive HTTP persistence. Date/time boundaries not covered. | PARTIAL | 70 | — |
| TC-024 | Access | จำกัดการเข้าถึงตามบัญชี บทบาท และขอบเขตแอป | Anonymous request blocked; role matrix and cross-app formula access not run in this case. | PARTIAL | 7 | — |
| TC-025 | Concurrency | การเขียนพร้อมกันรักษาข้อมูลและปฏิเสธเวอร์ชันเก่า | Only one of two concurrent versioned updates succeeds; 10–100 users not run. | PARTIAL | 19 | — |
| TC-026 | Performance | วัด latency และทรัพยากรตามขนาดข้อมูลที่กำหนด | {"rows":100,"firstMs":18,"p50Ms":13,"p95Ms":14,"p99Ms":14,"samples":10} | PARTIAL | 147 | — |
| TC-027 | Cache invalidation | อ่านค่าล่าสุดหลังเปลี่ยนข้อมูล สูตร การตั้งค่า หรือสิทธิ์ | Formula returns current count after insert and delete. Permission and settings cache not covered. | PARTIAL | 78 | — |
| TC-028 | Schema changes | แก้ Schema แล้วรักษาข้อมูลและแสดงผลกระทบต่อ dependency | PostgreSQL composite rehearsed rename, type conversion, Ref retarget and deletion, then restored encrypted backup. Dependency matrix not exhaustive. | PARTIAL | — | — |
| TC-029 | External API | แหล่งข้อมูลภายนอกตอบปกติและรับมือการตอบผิดพลาด | SQLite Builder, refresh, stable IDs, atomic import and controlled transport errors passed. External production endpoints and external formula matrix not verified. | PARTIAL | — | — |
| TC-030 | Lifecycle | สร้าง เผยแพร่ เปิด Runtime และอ่านข้อมูลหลังโหลดซ้ำ/รีสตาร์ต | Five apps created via Builder API; PostgreSQL publish, actual Edge runtime reload and stored finance row verified. Restart not covered. | PARTIAL | 1965 | — |
