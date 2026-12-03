import {getSystemRuntime,isUniversalPostgresRuntime} from "@/lib/system-runtime";
import { NextResponse } from "next/server";
import {readAppSettings} from "@/lib/settings-server";
export const dynamic="force-dynamic";
export async function GET(req:Request){if(isUniversalPostgresRuntime())return (await getSystemRuntime()).platform.branding(req);return NextResponse.json(readAppSettings(true),{headers:{"Cache-Control":"no-store"}});}
