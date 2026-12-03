import {cookieToken} from './auth-request';
export {SESSION_COOKIE,cookieToken,assertSameOrigin} from './auth-request';
import {AuthError} from './auth-error';
export {AuthError} from './auth-error';
import {executeLogin} from './auth-login-core';
import {recordAppUsage} from './app-usage';
import {assertAccountIdentity,ownerSetupFields} from './account-fields';
export {emailAddress,optionalEmail,validPassword} from './account-password-validation';
import {randomBytes} from "node:crypto";
import {hashPassword,verifyPassword} from './password';
import {AUTH_ATTEMPT_WINDOW,assertAttemptAllowed,authAttemptScopes,tokenHash} from './auth-attempt-policy';
export {hashPassword,verifyPassword} from './password';
export {tokenHash} from './auth-attempt-policy';
import type Database from "better-sqlite3";
import {db} from "./db";
import {SESSION_AGE,SESSION_IDLE} from './session-policy';
export {SESSION_AGE,SESSION_IDLE} from './session-policy';
export type AuthUser={id:number;name:string;email:string;role:string;avatar?:string;username?:string;nickname?:string;department?:string};

export function ownerExists(database:Database.Database=db){return !!database.prepare("SELECT 1 FROM _users LIMIT 1").get();}
export function createSession(user:AuthUser,database:Database.Database=db,now=Date.now()){
 const token=randomBytes(32).toString("base64url");database.prepare("DELETE FROM _sessions WHERE expires_at<=? OR last_seen<=?").run(now,now-SESSION_IDLE);
 database.prepare("INSERT INTO _sessions VALUES(?,?,?,?,?)").run(tokenHash(token),user.id,now,now,now+SESSION_AGE);return {token,user,expiresAt:now+SESSION_AGE};
}
export function sessionUser(token:string,database:Database.Database=db,now=Date.now()):AuthUser|null{
 if(!/^[A-Za-z0-9_-]{43}$/.test(token))return null;
 const row=database.prepare("SELECT u.id,u.name,COALESCE(u.email,'') AS email,u.role,u.username,u.nickname,u.department,s.last_seen,s.expires_at,u.active FROM _sessions s JOIN _users u ON u.id=s.user_id WHERE s.token_hash=?").get(tokenHash(token)) as AuthUser&{last_seen:number;expires_at:number;active:number}|undefined;
 if(!row)return null;if(!row.active||row.expires_at<=now||row.last_seen<=now-SESSION_IDLE){database.prepare("DELETE FROM _sessions WHERE token_hash=?").run(tokenHash(token));return null;}
 if(now-row.last_seen>=60000||row.expires_at<now+SESSION_AGE-60000)database.prepare("UPDATE _sessions SET last_seen=?,expires_at=? WHERE token_hash=?").run(now,now+SESSION_AGE,tokenHash(token));
 const avatar=(database.prepare("SELECT avatar FROM _user_profiles WHERE user_id=?").get(row.id) as {avatar:string}|undefined)?.avatar;return {id:row.id,name:row.name,email:row.email,role:row.role,...(row.username?{username:row.username}:{}),...(row.nickname?{nickname:row.nickname}:{}),...(row.department?{department:row.department}:{}),...(avatar?{avatar}:{})};
}
export function requestUser(req:Request){return sessionUser(cookieToken(req.headers.get("cookie")));}
export function revokeSession(token:string,database:Database.Database=db){database.prepare("DELETE FROM _sessions WHERE token_hash=?").run(tokenHash(token));}
function throttle(email:string,database:Database.Database){const now=Date.now(),scopes=authAttemptScopes(email);
 database.transaction(()=>{database.prepare("DELETE FROM _auth_attempts WHERE expires_at<=?").run(now);for(const [scope,limit] of scopes){const previous=database.prepare("SELECT count FROM _auth_attempts WHERE scope=?").get(scope) as {count:number}|undefined;assertAttemptAllowed(previous?.count??0,limit);}
 for(const [scope] of scopes)database.prepare("INSERT INTO _auth_attempts VALUES(?,1,?) ON CONFLICT(scope) DO UPDATE SET count=count+1").run(scope,now+AUTH_ATTEMPT_WINDOW);})();
}
export async function setupOwner(input:Record<string,unknown>,database:Database.Database=db){
 if(ownerExists(database))throw new AuthError("สร้างบัญชีเจ้าของแอปแล้ว กรุณาเข้าสู่ระบบ",409);
 const {email,password,username,nickname,department,name}=ownerSetupFields(input);
 throttle(username,database);const hash=await hashPassword(password);
 return database.transaction(()=>{if(ownerExists(database))throw new AuthError("สร้างบัญชีเจ้าของแอปแล้ว กรุณาเข้าสู่ระบบ",409);assertAccountIdentity(database,username,email);const row=database.prepare("INSERT INTO _users(name,email,password_hash,created_at,username,nickname,department) VALUES(?,?,?,?,?,?,?)").run(name,email,hash,Date.now(),username,nickname,department);database.prepare("DELETE FROM _auth_attempts").run();return createSession({id:Number(row.lastInsertRowid),name,email:email||"",username,nickname,department,role:"owner"},database);}).immediate();
}
export async function login(input:Record<string,unknown>,database:Database.Database=db){
 return executeLogin(input,{
  find:identifier=>database.prepare("SELECT *,COALESCE(email,'') AS email FROM _users WHERE username=? COLLATE NOCASE OR email=? COLLATE NOCASE").get(identifier,identifier) as (AuthUser&{password_hash:string;active:number})|undefined,
  throttle:identifier=>throttle(identifier,database),
  record:(user,event,status)=>recordAppUsage(database,user,null,event,'login',status),
  clearAttempt:identifier=>{database.prepare("DELETE FROM _auth_attempts WHERE scope=?").run(tokenHash(identifier));},
  createSession:user=>createSession(user,database)
 },verifyPassword);
}
