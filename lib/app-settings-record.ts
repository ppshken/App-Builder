import {DEFAULT_SETTINGS,type AppSettings} from './app-settings';
import {validateHeader} from './header-settings';
import {validateNavigation} from './navigation';

export const PUBLIC_SETTINGS_COLUMNS=[
  'name','icon','color','mode','font','font_weight','font_size','custom_color',
  'loading_style','loading_text','icon_image','navigation_json','header_json',
];
export const PRIVATE_SETTINGS_COLUMNS=[
  ...PUBLIC_SETTINGS_COLUMNS,'home_view','image_allow_gallery','image_max_edge','image_quality',
  'image_format','image_max_mb','image_storage','image_folder','display_defaults_json',
];

export function appSettingsFromRow(data:Record<string,unknown>|undefined,publicOnly:boolean):AppSettings{
  if(!data)return DEFAULT_SETTINGS;
  const {id,list_card_templates_json,header_json,navigation_json,display_defaults_json,list_reference_version,...settings}=data;
  return {
    ...DEFAULT_SETTINGS,...settings,
    image_allow_gallery:settings.image_allow_gallery===undefined?DEFAULT_SETTINGS.image_allow_gallery:!!settings.image_allow_gallery,
    header:validateHeader(JSON.parse(String(header_json||'{}'))),
    navigation:validateNavigation(JSON.parse(String(navigation_json||'{}'))),
    display_defaults:publicOnly?{}:JSON.parse(String(display_defaults_json||'{}')),
  };
}

export function appSettingsValues(settings:AppSettings){
  const {header,navigation,display_defaults,image_allow_gallery,...values}=settings;
  // Select only persisted settings. Validation can retain other keys from a partial request.
  return {
    name:values.name,icon:values.icon,color:values.color,mode:values.mode,
    font:values.font,font_weight:values.font_weight,font_size:values.font_size,
    loading_style:values.loading_style,loading_text:values.loading_text,custom_color:values.custom_color,
    icon_image:values.icon_image,home_view:values.home_view,image_max_edge:values.image_max_edge,
    image_quality:values.image_quality,image_format:values.image_format,image_max_mb:values.image_max_mb,
    image_storage:values.image_storage,image_folder:values.image_folder,image_allow_gallery:image_allow_gallery?1:0,
    header_json:JSON.stringify(header),navigation_json:JSON.stringify(navigation),display_defaults_json:JSON.stringify(display_defaults),
  };
}

export function appSettingsViewReferences(settings:AppSettings){
  return [
    {name:settings.header.notifications_view,primaryOnly:false,error:'หน้าแจ้งเตือนต้องเป็น View หลักหรือเมนูที่มีอยู่'},
    {name:settings.navigation.featured_view,primaryOnly:true,error:'เมนูเด่นต้องเป็น View ตำแหน่ง Primary ที่มีอยู่'},
    {name:settings.home_view,primaryOnly:false,error:'หน้าแรกต้องเป็น View หลักหรือเมนูที่มีอยู่ และไม่ใช่ฟอร์มหรือรายละเอียด'},
  ];
}
