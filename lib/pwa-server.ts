import {platformDatabase,db} from './db';
import {validApplicationId,withApplication} from './application-context';
import {readAppSettings} from './settings-server';
import {themeColors,type AppSettings} from './app-settings';
import {findSystemPublicAppSettings} from './system-application-catalog';
import {readSystemBrandImage} from './system-images-http';
import {getSystemRuntime,isUniversalPostgresRuntime} from './system-runtime';

function installationBrand(settings:AppSettings,image?:{mime:string;data:Buffer}|null){
  return {
    name:settings.name,color:themeColors(settings,false).accent,icon:settings.icon,
    image:image&&['image/png','image/jpeg','image/webp'].includes(image.mime)?'data:'+image.mime+';base64,'+image.data.toString('base64'):'',
  };
}

/** Only installation branding is public. No account, schema, row or permission data. */
export async function pwaBrand(id:string,includeImage=false){
  if(!validApplicationId(id))return null;
  if(isUniversalPostgresRuntime()){
    const {database}=await getSystemRuntime();
    const settings=await database.transaction(session=>findSystemPublicAppSettings(session,id));
    return settings?installationBrand(settings,includeImage?await readSystemBrandImage(database,id,settings.icon_image):null):null;
  }
  if(!platformDatabase().prepare('SELECT 1 FROM _applications WHERE id=?').get(id))return null;
  return withApplication({id},()=>{
    const settings=readAppSettings(true);
    const image=includeImage&&settings.icon_image.startsWith('/api/images/')
      ?db.prepare('SELECT mime,data FROM _images WHERE id=?').get(settings.icon_image.slice('/api/images/'.length)) as {mime:string;data:Buffer}|undefined
      :null;
    return installationBrand(settings,image);
  });
}
