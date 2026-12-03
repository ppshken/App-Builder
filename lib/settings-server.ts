import {db} from "./db";
import type {AppSettings} from "./app-settings";
import {PUBLIC_SETTINGS_COLUMNS,appSettingsFromRow} from './app-settings-record';
export function readAppSettings(publicOnly=false):AppSettings{
 const columns=publicOnly?PUBLIC_SETTINGS_COLUMNS.join(','):'*';
 const data=db.prepare("SELECT "+columns+" FROM _app_settings WHERE id=1").get() as Record<string,unknown>|undefined;
 return appSettingsFromRow(data,publicOnly);
}
