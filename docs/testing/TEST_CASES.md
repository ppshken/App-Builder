# กรณีทดสอบ App Builder

| รหัส | แอปทดสอบ | โมดูล | ผลที่คาดไว้ก่อนรัน |
| --- | --- | --- | --- |
| TC-001 | Inventory | CRUD | เพิ่ม อ่าน แก้ ลบ ตรวจค่าเริ่มต้น บังคับกรอก รหัสและข้อมูลที่บันทึก |
| TC-002 | Inventory | Arithmetic | ผลคูณ 450 และหลังลดราคา 405 รวมเลขติดลบ ศูนย์ และ null |
| TC-003 | Inventory | Logic | IF, IFS, AND, OR, NOT และเงื่อนไขซ้อนให้ผลถูกต้อง |
| TC-004 | Inventory | SELECT | สินค้า Active 70 รายการแบบไม่ซ้ำ แล้วเหลือ 69 หลังอัปเดต |
| TC-005 | Sales | Row context | คำสั่งซื้อสองรายการคืนเฉพาะแถวลูกของตน |
| TC-006 | Inventory | Nested SELECT | ชุด ID ถูกต้องสำหรับความลึก 2, 3 และ 5 รวมผลว่าง |
| TC-007 | Sales | Bidirectional SELECT | ดึงจากสินค้ากลับไปยังคำสั่งซื้อและไม่ปะปนแถว |
| TC-008 | Sales | Ref | ค่าปลายทางถูกต้องและสะท้อนการแก้ไข รับมือค่าว่างและรหัสผิด |
| TC-009 | Sales | Ref chain | อ่าน Ref ข้าม 1, 2, 3, 5 และ 10 ระดับตามที่รองรับ |
| TC-010 | Sales | Related | จำนวนรายการลูก 5 → 6 → 5 และ Inline สอดคล้อง |
| TC-011 | Sales | Calculation chain | ยอดรวม 337.05 และ 529.65 ยอดคงเหลือ 237.05 และ 429.65 |
| TC-012 | Finance | Deep dependency | 190 → 290 เมื่อแก้ต้นทาง และตรวจความลึก 20/50 ระดับ |
| TC-013 | Finance | Circular dependency | ปฏิเสธวงจรในและข้ามตารางโดยระบบยังตอบสนอง |
| TC-014 | Inspection | Dynamic Valid_If | รับ Ref ของกลุ่มที่ตรงประเภทและปฏิเสธค่าที่ไม่อยู่ในตัวเลือก |
| TC-015 | Sales | Aggregate | SUM/COUNT/AVERAGE/MIN/MAX/UNIQUE/SORT/ANY ให้ผลที่กำหนด |
| TC-016 | Sales | LOOKUP | คืนราคาที่ตรงและได้ค่าว่างเมื่อไม่พบ รวมกรณีค่าซ้ำและ LOOKUP ซ้อน |
| TC-017 | Sales | Reactive form | คำนวณก่อนบันทึกและยกเลิกได้โดยไม่มีข้อมูลค้าง |
| TC-018 | Inspection | Conditional fields | Show/Editable/Required ทำงานตามบริบทและ API บังคับสิทธิ์ |
| TC-019 | Finance | Virtual and physical | ค่าคำนวณตรงกับต้นทาง และ Virtual ไม่กลายเป็นคอลัมน์จริง |
| TC-020 | HR | Actions | Action บันทึกค่าตามเงื่อนไขและย้อนธุรกรรมเมื่อขั้นต่อไปเสีย |
| TC-021 | Sales | Bulk actions | ตรวจหลายขนาด แยกผลรายแถว และบังคับสิทธิ์ |
| TC-022 | HR | Workflow | สร้างงาน รันขั้นตอน และตรวจประวัติพร้อมผลบันทึกจริง |
| TC-023 | Finance | Data types | ภาษาไทย Emoji ทศนิยมและ null ไม่เสียค่า รวมวันและเวลา |
| TC-024 | HR | Access | จำกัดการเข้าถึงตามบัญชี บทบาท และขอบเขตแอป |
| TC-025 | HR | Concurrency | การเขียนพร้อมกันรักษาข้อมูลและปฏิเสธเวอร์ชันเก่า |
| TC-026 | Inventory | Performance | วัด latency และทรัพยากรตามขนาดข้อมูลที่กำหนด |
| TC-027 | Inventory | Cache invalidation | อ่านค่าล่าสุดหลังเปลี่ยนข้อมูล สูตร การตั้งค่า หรือสิทธิ์ |
| TC-028 | Finance | Schema changes | แก้ Schema แล้วรักษาข้อมูลและแสดงผลกระทบต่อ dependency |
| TC-029 | Inspection | External API | แหล่งข้อมูลภายนอกตอบปกติและรับมือการตอบผิดพลาด |
| TC-030 | Finance | Lifecycle | สร้าง เผยแพร่ เปิด Runtime และอ่านข้อมูลหลังโหลดซ้ำ/รีสตาร์ต |
