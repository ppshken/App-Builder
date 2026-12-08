export type PublicFormRecord = {
  id: string;
  slug: string;
  app_id: string;
  table_name: string;
  title: string;
  description: string;
  success_message: string;
  visible_columns: string[];
  fixed_values: Record<string, string>;
  tracking_enabled: boolean;
  tracking_columns: string[];
  active: boolean;
  expires_at: number | null;
  max_submissions: number | null;
  submission_count: number;
  created_by: number;
  created_at: number;
};

export const PUBLIC_SUPPORTED_TYPES = new Set([
  "text",
  "longtext",
  "number",
  "decimal",
  "date",
  "datetime",
  "time",
  "yesno",
  "enum",
  "enumlist",
  "phone",
  "email",
  "url",
  "price",
  "percent",
  "rating",
  "color",
  "duration",
]);
