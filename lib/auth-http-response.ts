import {APPLICATION_COOKIE,applicationCookie,validApplicationId} from "./application-context";
import {NextResponse} from "next/server";
import {SESSION_COOKIE} from './auth-request';
import {SESSION_AGE} from './session-policy';
import {AuthError} from './auth-error';
export function setSessionCookie(response:Response,req:Request,token:string){if(response.headers.getSetCookie().some(value=>value.startsWith(SESSION_COOKIE+"=")))return;const cookie=new NextResponse();cookie.cookies.set(SESSION_COOKIE,token,{httpOnly:true,sameSite:"lax",secure:new URL(req.url).protocol==="https:",path:"/",maxAge:token?SESSION_AGE/1000:0});const raw=req.headers.get("cookie"),app=applicationCookie(raw);if(token&&raw?.split(';').some(part=>part.trim().startsWith(APPLICATION_COOKIE+'='))&&validApplicationId(app)&&!/(?:^|,\s*)nocode_app=/.test(response.headers.get('Set-Cookie')||''))cookie.cookies.set(APPLICATION_COOKIE,app,{httpOnly:true,sameSite:'strict',secure:new URL(req.url).protocol==='https:',path:'/',maxAge:SESSION_AGE/1000});for(const value of cookie.headers.getSetCookie())response.headers.append("Set-Cookie",value);}
export function authJsonResponse(req:Request,data:unknown,token?:string,status=200){
 const response=NextResponse.json(data,{status,headers:{"Cache-Control":"no-store"}});
 if(token!==undefined)setSessionCookie(response,req,token);
 return response;
}
export function authFailure(error:unknown){return NextResponse.json({error:error instanceof AuthError?error.message:"ทำรายการไม่ได้ กรุณาลองใหม่"},{status:error instanceof AuthError?error.status:400,headers:{"Cache-Control":"no-store"}});}
