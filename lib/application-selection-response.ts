import {NextResponse} from 'next/server';
import {APPLICATION_COOKIE} from './application-context';
import {DRAFT_COOKIE} from './draft-cookie';
import {SESSION_AGE} from './session-policy';

export function applicationSelectionResponse(request:Request,id:string){
  const response=NextResponse.json({ok:true,id},{headers:{'Cache-Control':'no-store'}});
  setApplicationSelectionCookies(response,request,id);
  return response;
}

export function setApplicationSelectionCookies(response:NextResponse,request:Request,id:string){
  response.cookies.set(APPLICATION_COOKIE,id,{
    httpOnly:true,sameSite:'strict',secure:new URL(request.url).protocol==='https:',path:'/',maxAge:SESSION_AGE/1000,
  });
  response.cookies.set(DRAFT_COOKIE,'',{httpOnly:true,sameSite:'strict',path:'/',maxAge:0});
}
