import * as legacy from '@/lib/action-api';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
export const dynamic='force-dynamic';
export async function GET(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.listActions(req);
  return legacy.GET(req,ctx);
}
export async function POST(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.createAction(req);
  return legacy.POST(req,ctx);
}
export async function PUT(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.updateAction(req);
  return legacy.PUT(req,ctx);
}
export async function DELETE(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.deleteAction(req);
  return legacy.DELETE(req,ctx);
}
