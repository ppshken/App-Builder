export type ApiKeyRecord = {
  id: string;
  app_id: string;
  label: string;
  key_prefix: string;
  allowed_tables: string[];
  can_read: boolean;
  can_create: boolean;
  can_update: boolean;
  can_delete: boolean;
  active: boolean;
  expires_at: number | null;
  last_used_at: number | null;
  request_count: number;
  created_at: number;
};

export type IncomingWebhookRecord = {
  id: string;
  token: string;
  app_id: string;
  label: string;
  table_name: string;
  mode: "insert" | "upsert";
  upsert_key: string;
  field_map: Record<string, string>;
  fixed_values: Record<string, string>;
  has_secret: boolean;
  active: boolean;
  hit_count: number;
  last_hit_at: number | null;
  created_at: number;
};

export type ExternalApiLogRecord = {
  id: string;
  app_id: string;
  kind: "rest_api" | "webhook";
  source_id: string;
  source_label: string;
  method: string;
  table_name: string;
  status_code: number;
  message: string;
  created_at: number;
};
