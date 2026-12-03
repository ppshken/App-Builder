import * as legacy from '@/lib/view-api';
import {getSystemRuntime,isUniversalPostgresRuntime} from '@/lib/system-runtime';
export const dynamic='force-dynamic';
export async function GET(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.listViews(req);
  return legacy.GET(req,ctx);
}
export async function POST(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.createView(req);
  return legacy.POST(req,ctx);
}
export async function PUT(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.updateView(req);
  return legacy.PUT(req,ctx);
}
export async function DELETE(req:Request,ctx:unknown){
  if(isUniversalPostgresRuntime())return (await getSystemRuntime()).builder.deleteView(req);
  return legacy.DELETE(req,ctx);
}
