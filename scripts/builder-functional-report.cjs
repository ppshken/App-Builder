const fs = require('node:fs');
const path = require('node:path');

const cases = [
 ['CRUD','Inventory','เพิ่ม อ่าน แก้ ลบ ตรวจค่าเริ่มต้น บังคับกรอก รหัสและข้อมูลที่บันทึก'],
 ['Arithmetic','Inventory','ผลคูณ 450 และหลังลดราคา 405 รวมเลขติดลบ ศูนย์ และ null'],
 ['Logic','Inventory','IF, IFS, AND, OR, NOT และเงื่อนไขซ้อนให้ผลถูกต้อง'],
 ['SELECT','Inventory','สินค้า Active 70 รายการแบบไม่ซ้ำ แล้วเหลือ 69 หลังอัปเดต'],
 ['Row context','Sales','คำสั่งซื้อสองรายการคืนเฉพาะแถวลูกของตน'],
 ['Nested SELECT','Inventory','ชุด ID ถูกต้องสำหรับความลึก 2, 3 และ 5 รวมผลว่าง'],
 ['Bidirectional SELECT','Sales','ดึงจากสินค้ากลับไปยังคำสั่งซื้อและไม่ปะปนแถว'],
 ['Ref','Sales','ค่าปลายทางถูกต้องและสะท้อนการแก้ไข รับมือค่าว่างและรหัสผิด'],
 ['Ref chain','Sales','อ่าน Ref ข้าม 1, 2, 3, 5 และ 10 ระดับตามที่รองรับ'],
 ['Related','Sales','จำนวนรายการลูก 5 → 6 → 5 และ Inline สอดคล้อง'],
 ['Calculation chain','Sales','ยอดรวม 337.05 และ 529.65 ยอดคงเหลือ 237.05 และ 429.65'],
 ['Deep dependency','Finance','190 → 290 เมื่อแก้ต้นทาง และตรวจความลึก 20/50 ระดับ'],
 ['Circular dependency','Finance','ปฏิเสธวงจรในและข้ามตารางโดยระบบยังตอบสนอง'],
 ['Dynamic Valid_If','Inspection','รับ Ref ของกลุ่มที่ตรงประเภทและปฏิเสธค่าที่ไม่อยู่ในตัวเลือก'],
 ['Aggregate','Sales','SUM/COUNT/AVERAGE/MIN/MAX/UNIQUE/SORT/ANY ให้ผลที่กำหนด'],
 ['LOOKUP','Sales','คืนราคาที่ตรงและได้ค่าว่างเมื่อไม่พบ รวมกรณีค่าซ้ำและ LOOKUP ซ้อน'],
 ['Reactive form','Sales','คำนวณก่อนบันทึกและยกเลิกได้โดยไม่มีข้อมูลค้าง'],
 ['Conditional fields','Inspection','Show/Editable/Required ทำงานตามบริบทและ API บังคับสิทธิ์'],
 ['Virtual and physical','Finance','ค่าคำนวณตรงกับต้นทาง และ Virtual ไม่กลายเป็นคอลัมน์จริง'],
 ['Actions','HR','Action บันทึกค่าตามเงื่อนไขและย้อนธุรกรรมเมื่อขั้นต่อไปเสีย'],
 ['Bulk actions','Sales','ตรวจหลายขนาด แยกผลรายแถว และบังคับสิทธิ์'],
 ['Workflow','HR','สร้างงาน รันขั้นตอน และตรวจประวัติพร้อมผลบันทึกจริง'],
 ['Data types','Finance','ภาษาไทย Emoji ทศนิยมและ null ไม่เสียค่า รวมวันและเวลา'],
 ['Access','HR','จำกัดการเข้าถึงตามบัญชี บทบาท และขอบเขตแอป'],
 ['Concurrency','HR','การเขียนพร้อมกันรักษาข้อมูลและปฏิเสธเวอร์ชันเก่า'],
 ['Performance','Inventory','วัด latency และทรัพยากรตามขนาดข้อมูลที่กำหนด'],
 ['Cache invalidation','Inventory','อ่านค่าล่าสุดหลังเปลี่ยนข้อมูล สูตร การตั้งค่า หรือสิทธิ์'],
 ['Schema changes','Finance','แก้ Schema แล้วรักษาข้อมูลและแสดงผลกระทบต่อ dependency'],
 ['External API','Inspection','แหล่งข้อมูลภายนอกตอบปกติและรับมือการตอบผิดพลาด'],
 ['Lifecycle','Finance','สร้าง เผยแพร่ เปิด Runtime และอ่านข้อมูลหลังโหลดซ้ำ/รีสตาร์ต'],
];

const [input, output = 'docs/testing'] = process.argv.slice(2);
if (!input) throw new Error('Usage: node scripts/builder-functional-report.cjs <results.json> [report directory]');
const evidence = JSON.parse(fs.readFileSync(input, 'utf8'));
fs.mkdirSync(output, {recursive:true});
const artifact = (name, body) => fs.writeFileSync(path.join(output,name),body.trimEnd()+'\n');
const results = cases.map(([module,app,expected],index)=>{
  const id='TC-'+String(index+1).padStart(3,'0');
  const row=evidence.cases.find(item=>item.id===id);
  const status=row?.status ?? (evidence.fixtureError?'BLOCKED':'NOT RUN');
  return {id,module,app,expected,actual:row?.actual??evidence.fixtureError??'ยังไม่มีการรันเฉพาะกรณี',status,ms:row?.ms??null,bugId:row?.bugId??null};
});
const counts=Object.fromEntries(['PASS','FAIL','PARTIAL','BLOCKED','NOT SUPPORTED','NOT RUN'].map(status=>[status,results.filter(r=>r.status===status).length]));
const decided=counts.PASS+counts.FAIL;
const rate=decided?100*counts.PASS/decided:null;
const inline=(value)=>String(typeof value==='object'?JSON.stringify(value):value).replace(/\|/g,'\\|').replace(/\s+/g,' ');
artifact('TEST_RESULTS.json',JSON.stringify({environment:evidence.environment??'isolated PostgreSQL 17',apps:evidence.apps,tables:evidence.tables,counts,passRatePercent:rate,otherSuites:evidence.otherSuites??{},results},null,2));
artifact('TEST_CASES.md','# กรณีทดสอบ App Builder\n\n| รหัส | แอปทดสอบ | โมดูล | ผลที่คาดไว้ก่อนรัน |\n| --- | --- | --- | --- |\n'+results.map(r=>'| '+[r.id,r.app,r.module,r.expected].map(inline).join(' | ')+' |').join('\n'));
artifact('TEST_RESULTS.md','# ผลทดสอบ App Builder\n\n| รหัส | โมดูล | คาดไว้ | ผลจริง | สถานะ | เวลา ms | บัค |\n| --- | --- | --- | --- | --- | ---: | --- |\n'+results.map(r=>'| '+[r.id,r.module,r.expected,r.actual,r.status,r.ms??'—',r.bugId??'—'].map(inline).join(' | ')+' |').join('\n'));
artifact('TEST_SUMMARY.md','# สรุปผลทดสอบ App Builder\n\nแผนมี '+results.length+' กรณี รันจริง ' + evidence.cases.length+' กรณี\n\n'+Object.entries(counts).map(([status,count])=>'- '+status+' '+count).join('\n')+'\n\nอัตราผ่านใช้ PASS ÷ (PASS + FAIL) เท่านั้น ได้ '+(rate===null?'ยังคำนวณไม่ได้':rate.toFixed(1)+'%')+' ส่วน PARTIAL ไม่นับเป็นผ่าน\n\nดูข้อจำกัดและผลระดับระบบใน [แผนการทดสอบ](TEST_PLAN.md) และ [รายงานบัค](BUG_REPORT.md)');
