import {draftCookie} from '@/lib/releases';
import {publishMedia} from '@/lib/media-location';
import {profileFields} from '@/lib/account-fields';
import {db} from '@/lib/db';
import {requestUser,assertSameOrigin,AuthError,validPassword,verifyPassword,hashPassword,cookieToken,tokenHash} from '@/lib/auth';
import {authResponse,authFailure} from '@/lib/auth-response';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
export const dynamic='force-dynamic';
export async function GET(req:Request){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).auth.profile(req);try{const user=requestUser(req);if(!user)throw new AuthError('กรุณาเข้าสู่ระบบ',401);const role=db.prepare('SELECT label FROM _roles WHERE name=?').get(user.role) as {label:string}|undefined;return authResponse(req,{user,roleLabel:role?.label||user.role,active:true});}catch(e){return authFailure(e);}}
export async function PATCH(req:Request){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).auth.updateProfile(req);try{assertSameOrigin(req);const user=requestUser(req);if(!user)throw new AuthError('กรุณาเข้าสู่ระบบ',401);if(draftCookie(req))throw new AuthError('กลับเวอร์ชันจริงก่อนแก้ไขบัญชีผู้ใช้',409);if(Number(req.headers.get('content-length'))>300000)throw new AuthError('รูปภาพใหญ่เกินไป');const text=await req.text();if(text.length>300000)throw new AuthError('รูปภาพใหญ่เกินไป');const input=JSON.parse(text);if(input.op==='password'){
 const password=validPassword(input.password);if(typeof input.currentPassword!=='string'||input.currentPassword.length>128)throw new AuthError('กรุณากรอกรหัสผ่านเดิม');
 // Reuse the login throttle, including its global and per-account limits.
 const {login,revokeSession}=await import('@/lib/auth');const checked=await login({username:user.username||user.email,password:input.currentPassword});revokeSession(checked.token);
 const previous=db.prepare('SELECT password_hash FROM _users WHERE id=? AND active=1').get(user.id) as {password_hash:string}|undefined;
 if(!previous||!await verifyPassword(input.currentPassword,previous.password_hash))throw new AuthError('รหัสผ่านเดิมไม่ถูกต้อง');const hash=await hashPassword(password);
 db.transaction(()=>{if(db.prepare('UPDATE _users SET password_hash=? WHERE id=? AND active=1 AND password_hash=?').run(hash,user.id,previous.password_hash).changes!==1)throw new AuthError('บัญชีมีการเปลี่ยนแปลง กรุณาลองใหม่',409);db.prepare('DELETE FROM _sessions WHERE user_id=? AND token_hash<>?').run(user.id,tokenHash(cookieToken(req.headers.get('cookie'))));})();return authResponse(req,{ok:true});
 }
 const {name,avatar,nickname}=profileFields(input);
 db.transaction(()=>{db.prepare('UPDATE _users SET name=?,nickname=? WHERE id=? AND active=1').run(name,nickname,user.id);db.prepare('INSERT INTO _user_profiles(user_id,avatar) VALUES(?,?) ON CONFLICT(user_id) DO UPDATE SET avatar=excluded.avatar').run(user.id,avatar);publishMedia(db,{avatar});})();return GET(req);
 }catch(e){return authFailure(e);}}
