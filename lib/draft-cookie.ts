export const DRAFT_COOKIE='nocode_draft';
export function draftCookie(req:Request){return req.headers.get('cookie')?.split(';').map(x=>x.trim()).find(x=>x.startsWith(DRAFT_COOKIE+'='))?.slice(DRAFT_COOKIE.length+1)||'';}
