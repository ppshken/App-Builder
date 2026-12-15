import { ICON_CATALOG, type IconName } from "./icons";

export const ACTION_KINDS = {
  set: "เปลี่ยนค่าคอลัมน์",
  modal_input: "เปิด Modal กรอกข้อมูลด่วน (INPUT)",
  add_to_table: "เพิ่มแถวไปยังตารางอื่น",
  execute_on_rows: "รัน Action กับชุดแถวในตารางอื่น",
  export_pdf: "สร้างและเปิดไฟล์ PDF ทันที",
  copy_text: "คัดลอกข้อความลงคลิปบอร์ด",
  open_map: "เปิดแผนที่นำทาง (Google Maps)",
  call_webhook: "เรียก Webhook / API ภายนอก",
  automation: "เริ่ม Automation",
  delete: "ลบแถวข้อมูล",
  copy: "คัดลอกแถวข้อมูล",
  add: "เพิ่มแถวข้อมูล",
  open_view: "เปิดหน้า View",
  open_url: "เปิดลิงก์",
  open_file: "เปิดไฟล์",
  edit_form: "เปิดฟอร์มแก้ไขแถวนี้",
  new_form: "เปิดฟอร์มเพิ่มข้อมูล",
  call: "เปิดโทรศัพท์เพื่อโทรออก",
  sms: "เปิดข้อความ SMS",
  email: "เปิดอีเมล",
  grouped: "ทำหลาย Action ตามลำดับ",
  open_detail: "ดูรายละเอียดข้อมูล",
} as const;

export type ActionKind = keyof typeof ACTION_KINDS;

export type ActionAppearance = {
  position?: "primary" | "prominent" | "inline" | "hide";
  icon: IconName;
  style: "solid" | "outline" | "text" | "circle";
  color: string;
  size: "small" | "normal" | "large";
  icon_only: boolean;
};

export type ModalInputField = {
  column: string;
  required?: boolean;
  default_expr?: string;
};

export type ActionConfig = {
  value_mode?: "snapshot" | "sequential";
  automation_name?: string;
  url_expr?: string;
  url_target?: "_blank" | "_self";
  file_column?: string;
  view_name?: string;
  actions?: string[];
  row_expr?: string;
  initial_values?: Record<string, string>;
  // modal_input (AppSheet INPUT)
  modal_title?: string;
  modal_submit_label?: string;
  input_columns?: ModalInputField[];
  // add_to_table & execute_on_rows
  target_table?: string;
  target_values?: Record<string, string>;
  target_action?: string;
  target_rows_expr?: string;
  // export_pdf
  pdf_template?: string;
  pdf_filename_expr?: string;
  // copy_text
  text_expr?: string;
  // open_map
  map_expr?: string;
  // call_webhook
  webhook_url_expr?: string;
  webhook_method?: "POST" | "GET" | "PUT" | "PATCH";
  webhook_headers_json?: string;
  webhook_body_expr?: string;
  // Global enhancements
  toast_message_expr?: string;
  confirmation_expr?: string;
};

export function actionPermission(kind: string): "read" | "create" | "update" | "delete" {
  return kind === "delete"
    ? "delete"
    : ["copy", "add", "new_form"].includes(kind)
    ? "create"
    : ["set", "edit_form", "modal_input"].includes(kind)
    ? "update"
    : "read";
}

function defaultIconForKind(kind: string): IconName {
  if (kind === "call") return "phone";
  if (kind === "sms") return "message";
  if (kind === "email") return "mail";
  if (kind === "edit_form" || kind === "modal_input") return "edit";
  if (kind === "new_form" || kind === "add" || kind === "add_to_table") return "plus";
  if (kind === "grouped" || kind === "execute_on_rows") return "list";
  if (kind === "delete") return "trash";
  if (kind === "copy" || kind === "copy_text") return "copy";
  if (kind === "export_pdf") return "download";
  if (kind === "open_file") return "file";
  if (kind === "open_map") return "map";
  if (kind.startsWith("open_") || kind === "call_webhook") return "external";
  return "check";
}

export function appearance(value: any, kind: string = "set"): ActionAppearance {
  const a = {
    icon: defaultIconForKind(kind),
    style: "outline",
    color: "",
    size: "normal",
    icon_only: false,
    ...value,
  };
  if (
    (a.position !== undefined && !["primary", "prominent", "inline", "hide"].includes(a.position)) ||
    !ICON_CATALOG.some((i) => i.name === a.icon) ||
    !["solid", "outline", "text", "circle"].includes(a.style) ||
    !["small", "normal", "large"].includes(a.size) ||
    typeof a.icon_only !== "boolean" ||
    typeof a.color !== "string" ||
    (a.color !== "" && !/^#[a-f\d]{6}$/i.test(a.color))
  ) {
    throw Error("รูปแบบปุ่มไม่ถูกต้อง กรุณาเลือกไอคอน สไตล์ ขนาด และสี #RRGGBB");
  }
  if (a.style === "circle") a.icon_only = false;
  else if (a.position === "primary") a.icon_only = true;
  return a;
}

export function safeActionUrl(value: unknown) {
  if (typeof value !== "string" || value.length > 2000)
    throw Error("ลิงก์ต้องเป็นข้อความไม่เกิน 2,000 ตัวอักษร");
  if (value.startsWith("/") && !value.startsWith("//") && !/[\\\r\n]/.test(value))
    return value;
  try {
    const u = new URL(value);
    if (["http:", "https:"].includes(u.protocol) && !u.username && !u.password)
      return u.href;
  } catch {}
  throw Error("ลิงก์ต้องเริ่มด้วย https://, http:// หรือ / และไม่มีชื่อผู้ใช้หรือรหัสผ่านในลิงก์");
}

export function communicationUrl(kind: string, value: unknown) {
  if (typeof value !== "string" || !value.trim() || value.length > 2000 || /[\r\n\x00]/.test(value))
    throw Error("กรุณากำหนดเบอร์โทรหรืออีเมลเป็นข้อความไม่เกิน 2,000 ตัวอักษร");
  const text = value.trim();
  if (kind === "email") {
    if (!/^[^\s@?&#:,]+@[^\s@?&#:,]+\.[^\s@?&#:,]+$/.test(text))
      throw Error("อีเมลไม่ถูกต้อง กรุณาระบุอีเมลเดียว");
    return "mailto:" + encodeURIComponent(text).replace(/%40/g, "@");
  }
  if (!/^\+?[0-9 ()-]{3,30}$/.test(text))
    throw Error("เบอร์โทรไม่ถูกต้อง ใช้ตัวเลขและเครื่องหมาย + เท่านั้น");
  return (kind === "call" ? "tel:" : "sms:") + text.replace(/[ ()-]/g, "");
}

export function actionConfigExpressions(config: ActionConfig): string[] {
  return [
    config.url_expr || "",
    config.row_expr || "",
    config.target_rows_expr || "",
    config.pdf_filename_expr || "",
    config.text_expr || "",
    config.map_expr || "",
    config.webhook_url_expr || "",
    config.webhook_body_expr || "",
    config.toast_message_expr || "",
    config.confirmation_expr || "",
    ...Object.values(config.initial_values || {}),
    ...Object.values(config.target_values || {}),
    ...(config.input_columns || []).map((f) => f.default_expr || ""),
  ].filter(Boolean);
}
