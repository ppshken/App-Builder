import {appSettingsValues} from '@/lib/app-settings-record';
import {publishMedia} from '@/lib/media-location';
import {assertImageAccess} from '@/lib/permissions';
import {imageDimensions} from '@/lib/images';
import {readAppSettings} from '@/lib/settings-server';
import {errorStatus,bad,errorMessage,readBody} from '@/lib/api';
import {withAuth} from '@/lib/auth-api';
import {NextResponse} from 'next/server';
import {db} from '@/lib/db';
import {validateSettings,AppSettings} from '@/lib/app-settings';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
export const dynamic='force-dynamic';
function readSettings(): AppSettings {return readAppSettings();}
async function handleGET() { try { return NextResponse.json(readSettings()); } catch(e) { return bad(errorMessage(e),errorStatus(e)); } }
async function handlePUT(req: Request) { try {
  const b = await readBody(req);
  const previous = readSettings();
  const v = validateSettings(b, previous);
  for(const path of [v.icon_image,v.header.app_image])if(path.startsWith('/api/images/')&&path!==previous.icon_image&&path!==previous.header.app_image)assertImageAccess(path.slice(12));
  if(v.header.notifications_view&&!db.prepare("SELECT 1 FROM _views WHERE name=? AND position IN ('primary','menu') AND kind NOT IN ('detail','form')").get(v.header.notifications_view))throw Error("หน้าแจ้งเตือนต้องเป็น View หลักหรือเมนูที่มีอยู่");
  if(v.header.profile_setting&&!db.prepare("SELECT 1 FROM _user_setting_defs WHERE name=? AND type='text'").get(v.header.profile_setting))throw Error("แหล่งรูปโปรไฟล์ต้องเป็นค่าตั้งค่าผู้ใช้ชนิดข้อความที่มีอยู่");
  if(v.header.app_image.startsWith('/api/images/')&&!db.prepare("SELECT 1 FROM _images WHERE id=?").get(v.header.app_image.slice(12)))throw Error("ไม่พบรูป Header กรุณาอัปโหลดใหม่");
  if(v.navigation.featured_view&&!db.prepare("SELECT 1 FROM _views WHERE name=? AND position='primary'").get(v.navigation.featured_view))throw Error("เมนูเด่นต้องเป็น View ตำแหน่ง Primary ที่มีอยู่");
  if(v.home_view&&!db.prepare("SELECT 1 FROM _views WHERE name=? AND position IN ('primary','menu') AND kind NOT IN ('detail','form')").get(v.home_view))throw Error("หน้าแรกต้องเป็น View หลักหรือเมนูที่มีอยู่ และไม่ใช่ฟอร์มหรือรายละเอียด");
  if(v.icon_image.startsWith('/api/images/')&&!db.prepare("SELECT 1 FROM _images WHERE id=?").get(v.icon_image.slice(12)))throw Error("ไม่พบรูปไอคอน กรุณาอัปโหลดใหม่");
  if(v.icon_image.startsWith('/api/images/')){const image=db.prepare("SELECT mime,data FROM _images WHERE id=?").get(v.icon_image.slice(12)) as {mime:string;data:Buffer};const size=imageDimensions(image.data,image.mime);if(!size||size.width!==512||size.height!==512)throw Error("รูปไอคอนต้องเป็น 512 × 512 พิกเซล กรุณาอัปโหลดผ่านช่องไอคอนแอพ");}
  const values=Object.entries(appSettingsValues(v));
  db.transaction(()=>{
    db.prepare('UPDATE _app_settings SET '+values.map(([column])=>column+'=?').join(',')+' WHERE id=1').run(...values.map(([,value])=>value));
    publishMedia(db,v);
  })();
  return NextResponse.json({ok:true});
} catch(e) { return bad(errorMessage(e),errorStatus(e)); } }

const legacyGET = withAuth(handleGET);
const legacyPUT = withAuth(handlePUT);
export async function GET(req: Request, ctx: unknown) {
  if (isUniversalPostgresRuntime()) return (await getSystemRuntime()).applications.settings(req);
  return legacyGET(req, ctx);
}
export async function PUT(req: Request, ctx: unknown) {
  if (isUniversalPostgresRuntime()) return (await getSystemRuntime()).applications.updateSettings(req);
  return legacyPUT(req, ctx);
}
