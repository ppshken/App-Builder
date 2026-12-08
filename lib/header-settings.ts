import {iconImageUrl} from "./media-settings";
import {DEFAULT_APPEARANCE,validateAppearance,type AppearanceStudioSettings} from "./appearance-settings";
export type BadgeColor = "red" | "blue" | "amber" | "green" | "neutral";
export type HeaderSettings={title_position:"left"|"center"|"right";title_source:"both"|"app"|"view"|"none";show_app_image:boolean;app_image:string;image_shape:"square"|"round";show_profile:boolean;profile_setting:string;show_notifications:boolean;notifications_view:string;notifications_badge?:boolean;notifications_badge_slice?:string;notifications_badge_color?:BadgeColor;show_reload:boolean;appearance?:AppearanceStudioSettings};
export const DEFAULT_HEADER:HeaderSettings={title_position:"left",title_source:"both",show_app_image:true,app_image:"",image_shape:"square",show_profile:false,profile_setting:"",show_notifications:false,notifications_view:"",notifications_badge:true,notifications_badge_slice:"",notifications_badge_color:"red",show_reload:true,appearance:DEFAULT_APPEARANCE};
export function validateHeader(value:unknown):HeaderSettings {
 if(!value||typeof value!=="object"||Array.isArray(value)||Object.keys(value).some(k=>!Object.hasOwn(DEFAULT_HEADER,k)))throw Error("การตั้งค่า Header ไม่ถูกต้อง");
 const h={...DEFAULT_HEADER,...value} as HeaderSettings;
 if(!["left","center","right"].includes(h.title_position)||!["both","app","view","none"].includes(h.title_source)||!["square","round"].includes(h.image_shape))throw Error("กรุณาเลือกรูปแบบ Header จากรายการ");
 for(const key of ["show_app_image","show_profile","show_notifications","show_reload"] as const)if(typeof h[key]!=="boolean")throw Error("การแสดงส่วน Header ต้องเป็นค่าเปิดหรือปิด");
 if(h.notifications_badge!==undefined&&typeof h.notifications_badge!=="boolean")throw Error("การแสดงตัวเลขแจ้งเตือนต้องเป็นเปิดหรือปิด");
 for(const key of ["profile_setting","notifications_view"] as const)if(typeof h[key]!=="string"||h[key]!==""&&!/^[a-z][a-z0-9_]{0,40}$/.test(h[key]))throw Error("กรุณาเลือกแหล่งข้อมูล Header จากรายการ");
 if(h.notifications_badge_slice!==undefined&&(typeof h.notifications_badge_slice!=="string"||h.notifications_badge_slice!==""&&!/^[a-z][a-z0-9_]{0,60}$/.test(h.notifications_badge_slice)))throw Error("กรุณาเลือก Slice สำหรับตัวเลขแจ้งเตือนให้ถูกต้อง");
 if(h.notifications_badge_color!==undefined&&!["red","blue","amber","green","neutral"].includes(h.notifications_badge_color))throw Error("สีของตัวเลขแจ้งเตือนไม่ถูกต้อง");
 return {...h,app_image:iconImageUrl(h.app_image),appearance:validateAppearance(h.appearance)};
}
export function headerProfileImage(settings:HeaderSettings,values:Record<string,unknown>={}){try{return settings.profile_setting?iconImageUrl(values[settings.profile_setting]??""):"";}catch{return "";}}
