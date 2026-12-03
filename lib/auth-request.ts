import {AuthError} from './auth-error';

export const SESSION_COOKIE="nocode_session";
export function assertLocalSetup(request:Request){
  const host=new URL('http://'+(request.headers.get('host')||new URL(request.url).host)).hostname;
  if(!['localhost','127.0.0.1','[::1]'].includes(host))throw new AuthError('สร้างเจ้าของแอปครั้งแรกผ่าน localhost เท่านั้น',403);
}
export function cookieToken(cookie:string|null){const value=cookie?.split(";").map(s=>s.trim()).find(s=>s.startsWith(SESSION_COOKIE+"="))?.slice(SESSION_COOKIE.length+1)||"";return /^[A-Za-z0-9_-]{43}$/.test(value)?value:"";}
export function assertSameOrigin(req:Request){const origin=req.headers.get("origin"),site=req.headers.get("sec-fetch-site"),target=new URL(req.url);let valid=true;if(origin){try{const source=new URL(origin);valid=source.host===(req.headers.get("host")||target.host)&&source.protocol===target.protocol;}catch{valid=false;}}if(site==="cross-site"||!valid)throw new AuthError("ทำรายการได้จากหน้าแอปนี้เท่านั้น",403);}
