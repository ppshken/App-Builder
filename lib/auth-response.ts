import {cookieToken,requestUser} from './auth';
import {authJsonResponse} from './auth-http-response';
export {authFailure,setSessionCookie} from './auth-http-response';

export function authResponse(req:Request,data:unknown,token?:string){const current=cookieToken(req.headers.get("cookie"));return authJsonResponse(req,data,token??(current&&requestUser(req)?current:undefined));}
