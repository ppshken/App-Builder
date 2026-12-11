import { createHash } from 'crypto';

type CacheEntry<V> = { value: V; expires: number; tags?: string[] };

/** Bounded in-memory LRU cache with TTL and prefix/tag invalidation. */
export class BoundedLruCache<V = unknown> {
  private readonly store = new Map<string, CacheEntry<V>>();
  private hits = 0;
  private misses = 0;

  constructor(private readonly maxEntries: number, private readonly defaultTtlMs: number) {}

  get(key: string): V | undefined {
    const entry = this.store.get(key);
    if (!entry) {
      this.misses++;
      return undefined;
    }
    if (entry.expires <= Date.now()) {
      this.store.delete(key);
      this.misses++;
      return undefined;
    }
    // Refresh LRU order
    this.store.delete(key);
    this.store.set(key, entry);
    this.hits++;
    return entry.value;
  }

  set(key: string, value: V, ttlMs = this.defaultTtlMs, tags?: string[]): void {
    if (this.store.has(key)) this.store.delete(key);
    this.store.set(key, { value, expires: Date.now() + ttlMs, tags });
    while (this.store.size > this.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
  }

  delete(key: string): void {
    this.store.delete(key);
  }

  invalidatePrefix(prefix: string): void {
    for (const key of this.store.keys()) {
      if (key.startsWith(prefix)) this.store.delete(key);
    }
  }

  invalidateTag(tag: string): void {
    for (const [key, entry] of this.store.entries()) {
      if (entry.tags?.includes(tag)) this.store.delete(key);
    }
  }

  clear(): void {
    this.store.clear();
  }

  stats() {
    return { size: this.store.size, max: this.maxEntries, hits: this.hits, misses: this.misses };
  }
}

type ServerCacheRegistry = {
  schema: BoundedLruCache<unknown>;
  refLabels: BoundedLruCache<unknown>;
  dataPages: BoundedLruCache<unknown>;
  badges: BoundedLruCache<unknown>;
  identity: BoundedLruCache<unknown>;
};

const GLOBAL_KEY = '__nocode_server_cache_v1__';

function getRegistry(): ServerCacheRegistry {
  const g = globalThis as Record<string, unknown>;
  if (!g[GLOBAL_KEY]) {
    g[GLOBAL_KEY] = {
      schema: new BoundedLruCache(600, 5 * 60 * 1000),      // 5 min
      refLabels: new BoundedLruCache(500, 5 * 60 * 1000),   // 5 min
      dataPages: new BoundedLruCache(400, 2 * 60 * 1000),   // 2 min (version-keyed!)
      badges: new BoundedLruCache(300, 30 * 1000),          // 30 sec
      identity: new BoundedLruCache(400, 15 * 1000),        // 15 sec
    } satisfies ServerCacheRegistry;
  }
  return g[GLOBAL_KEY] as ServerCacheRegistry;
}

export const serverCache = {
  get schema() { return getRegistry().schema; },
  get refLabels() { return getRegistry().refLabels; },
  get dataPages() { return getRegistry().dataPages; },
  get badges() { return getRegistry().badges; },
  get identity() { return getRegistry().identity; },
};

export function hashCacheToken(token: string): string {
  return createHash('sha256').update(token).digest('hex').slice(0, 24);
}

/** Call whenever Builder modifies tables, columns, views, slices, actions, or app settings. */
export function invalidateAppMetadataCache(appId?: string): void {
  const reg = getRegistry();
  if (!appId) {
    reg.schema.clear();
    reg.refLabels.clear();
    reg.dataPages.clear();
    reg.badges.clear();
    return;
  }
  const prefix = `${appId}:`;
  reg.schema.invalidatePrefix(prefix);
  reg.refLabels.invalidatePrefix(prefix);
  reg.dataPages.invalidatePrefix(prefix);
  reg.badges.invalidatePrefix(prefix);
}

/** Call whenever table data changes (POST/PUT/PATCH/DELETE/clear/import). */
export function invalidateTableDataCache(appId: string, table?: string): void {
  const reg = getRegistry();
  if (!table) {
    const prefix = `${appId}:`;
    reg.refLabels.invalidatePrefix(prefix);
    reg.dataPages.invalidatePrefix(prefix);
    reg.badges.invalidatePrefix(prefix);
    return;
  }
  // Clear ref labels for this table (cross-app shared tables too via tag)
  reg.refLabels.invalidateTag(`tbl:${table}`);
  // Clear data pages that depend on this table (either primary table or referenced table)
  reg.dataPages.invalidateTag(`tbl:${table}`);
  reg.dataPages.invalidatePrefix(`${appId}:${table}:`);
  // Clear badges for this app
  reg.badges.invalidatePrefix(`${appId}:`);
}

/** Call whenever a user logs out, changes password/profile, or roles/permissions are updated. */
export function invalidateIdentityCache(token?: string): void {
  const reg = getRegistry();
  if (token) {
    reg.identity.invalidatePrefix(`${hashCacheToken(token)}:`);
    return;
  }
  reg.identity.clear();
}

/** Automatically called by PostgresAdapter after a transaction commits. */
export function invalidateCachesForPhysicalTables(tables: Iterable<string>): void {
  const reg = getRegistry();
  let clearMeta = false;
  let clearIdentity = false;
  const dataTables = new Set<string>();
  for (const raw of tables) {
    if (!raw) continue;
    if (raw === '*') {
      clearMeta = true;
      clearIdentity = true;
      continue;
    }
    if (raw.startsWith('t_')) {
      dataTables.add(raw.slice(2));
      continue;
    }
    if (
      raw === '_tables' ||
      raw === '_columns' ||
      raw === '_table_shares' ||
      raw === '_application_datasets' ||
      raw.endsWith('_views') ||
      raw.endsWith('_slices') ||
      raw.endsWith('_actions') ||
      raw.endsWith('_app_settings') ||
      raw.endsWith('_table_overlays')
    ) {
      clearMeta = true;
    }
    if (
      raw === '_sessions' ||
      raw === '_users' ||
      raw === '_roles' ||
      raw === '_tables' ||
      raw === '_table_shares' ||
      raw === '_application_datasets' ||
      raw === '_application_members' ||
      raw === '_application_roles' ||
      raw === '_application_local_roles' ||
      raw === '_application_role_tables' ||
      raw === '_application_role_actions' ||
      raw === '_role_tables' ||
      raw === '_role_actions' ||
      raw === '_role_row_rules' ||
      raw === '_application_role_row_rules' ||
      raw === '_applications' ||
      raw.endsWith('_table_overlays') ||
      raw.endsWith('_role_actions') ||
      raw.endsWith('_role_tables') ||
      raw.endsWith('_role_row_rules') ||
      raw.endsWith('_application_local_roles')
    ) {
      clearIdentity = true;
    }
  }
  if (clearMeta) {
    reg.schema.clear();
    reg.refLabels.clear();
    reg.dataPages.clear();
    reg.badges.clear();
  } else if (dataTables.size > 0) {
    for (const tbl of dataTables) {
      reg.refLabels.invalidateTag(`tbl:${tbl}`);
      reg.dataPages.invalidateTag(`tbl:${tbl}`);
    }
    reg.badges.clear();
  }
  if (clearIdentity) {
    reg.identity.clear();
  }
}

export function getServerCacheStats() {
  const reg = getRegistry();
  return {
    schema: reg.schema.stats(),
    refLabels: reg.refLabels.stats(),
    dataPages: reg.dataPages.stats(),
    badges: reg.badges.stats(),
    identity: reg.identity.stats(),
  };
}
