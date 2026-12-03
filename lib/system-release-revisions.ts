import {databaseIdentifier,type DatabaseSession,type UniversalDatabase} from './database-core';
export class ReleaseRevisionChangedError extends Error {
  status=409;
  code='RELEASE_REVISION_CHANGED';
  constructor(){super('ข้อมูลหรือโครงสร้างเปลี่ยนหลังซ้อม กรุณาตรวจและซ้อมใหม่ก่อนเผยแพร่');}
}
export async function systemReleaseRevisionStamp(session:DatabaseSession,tables:string[]){
  if(tables.length>10000)throw new Error('Release revision table limit exceeded');
  for(const name of tables)databaseIdentifier('t_'+name);
  const result=await session.execute({kind:'releaseRevisionState',tables});
  const stamp=result.rows[0]?.stamp;
  if(typeof stamp!=='string')throw new Error('Invalid release revision result');
  return stamp;
}
/** Internal commit boundary only. Caller remains responsible for authorization and the migration plan. */
export async function withSystemReleaseRevision<T>(database:UniversalDatabase,tables:string[],expectedStamp:string,apply:(session:DatabaseSession)=>Promise<T>) {
  if(typeof expectedStamp!=='string'||!expectedStamp)throw new Error('Expected release revision is required');
  return database.transaction(async session=>{
    await session.execute({kind:'releaseWriteFence'});
    if(await systemReleaseRevisionStamp(session,tables)!==expectedStamp)throw new ReleaseRevisionChangedError();
    return apply(session);
  });
}
