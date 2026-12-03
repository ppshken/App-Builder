import {DEFAULT_SETTINGS,themeColors,type AppSettings} from './app-settings';
import type {IconName} from './icons';

export type ApplicationCardSettings={name:string;icon:IconName;icon_image:string;color:AppSettings['color'];custom_color:string};
export const APPLICATION_CARD_COLUMNS=['name','icon','icon_image','color','custom_color'];

export function applicationCard(app:{id:string;label:string;description:string;created_at:number},settings:ApplicationCardSettings|undefined,canManage:boolean){
  return {
    ...app,label:settings?.name||app.label,status:settings?'active' as const:'draft' as const,
    can_manage:canManage,icon:settings?.icon||'grid' as const,icon_image:settings?.icon_image||'',
    icon_color:settings?themeColors({...DEFAULT_SETTINGS,...settings},false).accent:undefined,
  };
}
