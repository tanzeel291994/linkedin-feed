/**
 * DuckDB-WASM bootstrap.
 *
 * Runs only inside the offscreen document. Two constraints shape this file:
 *   - MV3 forbids remote code, so the wasm module and its worker are copied into
 *     the extension at build time and loaded over chrome-extension:// URLs.
 *   - OPFS sync access handles are exclusive, so exactly one context may hold
 *     the database open. That context is the offscreen document, and everyone
 *     else goes through it.
 */
// The duckdb-wasm version is pinned exactly, and deliberately: on 1.33.1-dev57
// an `opfs://` database is created but every write silently lands nowhere —
// the file stays 0 bytes and the archive is empty after a restart. dev64 fixes
// it. `tests/e2e/probe.mjs` reproduces the difference in ~40 lines if this ever
// needs re-checking against a newer release.
import * as duckdb from '@duckdb/duckdb-wasm';
import type * as arrow from 'apache-arrow';
import { BOOTSTRAP_SQL, MIGRATIONS, SCHEMA_VERSION } from './schema';
import { log } from '@/common/log';

export const DB_PATH = 'opfs://feed-organizer.db';

let dbPromise: Promise<DuckHandle> | null = null;

export interface DuckHandle {
  db: duckdb.AsyncDuckDB;
  conn: duckdb.AsyncDuckDBConnection;
  /** False when OPFS was unavailable and we fell back to an in-memory database. */
  persisted: boolean;
  schema_version: number;
}

function assetUrl(path: string): string {
  return chrome.runtime.getURL(path);
}

/**
 * Only the exception-handling build ships.
 *
 * `selectBundle` falls back to `mvp` when the browser lacks WASM exception
 * handling — which shipped in Chrome 95, while MV3 and this build target need
 * far newer. So `mvp` was 39MB of a 79MB extension that no browser capable of
 * running it would ever load. Dropping it halves the download.
 *
 * If that assumption is ever wrong, `selectBundle` returns the eh bundle anyway
 * (it is the only one offered) and instantiation fails loudly at startup rather
 * than silently 404ing a file nobody listed.
 */
async function instantiate(): Promise<duckdb.AsyncDuckDB> {
  const eh = {
    mainModule: assetUrl('duckdb/duckdb-eh.wasm'),
    mainWorker: assetUrl('duckdb/duckdb-browser-eh.worker.js'),
  };
  // `DuckDBBundles` requires an `mvp` entry, so it points at the same binary
  // rather than at a file that is no longer shipped. On every browser that can
  // run this extension `selectBundle` chooses `eh` anyway; pointing `mvp`
  // somewhere real just means an exotic browser fails on instantiation with a
  // wasm error instead of on a 404 for a missing asset.
  const bundles: duckdb.DuckDBBundles = { mvp: eh, eh };
  // Feature-detects wasm exception handling locally — no network involved.
  const bundle = await duckdb.selectBundle(bundles);
  const worker = new Worker(bundle.mainWorker!);
  const db = new duckdb.AsyncDuckDB(new duckdb.ConsoleLogger(duckdb.LogLevel.WARNING), worker);
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker ?? null);
  return db;
}

async function openDatabase(db: duckdb.AsyncDuckDB): Promise<boolean> {
  try {
    await db.open({
      path: DB_PATH,
      accessMode: duckdb.DuckDBAccessMode.READ_WRITE,
      opfs: { fileHandling: 'auto' },
    });
    return true;
  } catch (err) {
    // Better to run degraded and say so loudly than to look like it worked.
    log.error(
      'OPFS unavailable — falling back to an in-memory database. Captures will NOT survive a restart.',
      err,
    );
    await db.open({ path: ':memory:' });
    return false;
  }
}

async function migrate(conn: duckdb.AsyncDuckDBConnection): Promise<number> {
  await conn.query(BOOTSTRAP_SQL);
  const current = Number(
    (await conn.query(`SELECT COALESCE(MAX(version), 0) AS v FROM schema_version`))
      .toArray()[0]?.v ?? 0,
  );

  for (const migration of MIGRATIONS) {
    if (migration.version <= current) continue;
    log.info(`applying migration v${migration.version}`);
    for (const stmt of migration.statements) await conn.query(stmt);
    await conn.query(
      `INSERT INTO schema_version (version, applied_at) VALUES (${migration.version}, ${Date.now()})`,
    );
  }
  return Math.max(current, SCHEMA_VERSION);
}

export function getDb(): Promise<DuckHandle> {
  dbPromise ??= (async () => {
    const db = await instantiate();
    const persisted = await openDatabase(db);
    const conn = await db.connect();
    const schema_version = await migrate(conn);
    log.info(`duckdb ready (persisted=${persisted}, schema=v${schema_version})`);
    return { db, conn, persisted, schema_version };
  })().catch((err) => {
    dbPromise = null; // let a later call retry rather than caching the failure
    throw err;
  });
  return dbPromise;
}

/**
 * Durably commits the current state to OPFS.
 *
 * Two steps, and both are load-bearing: `CHECKPOINT` folds the WAL into the
 * database file, and `flushFiles()` pushes DuckDB's buffered file writes through
 * the OPFS access handle. Without the second one the file on disk stays empty
 * and everything silently vanishes on restart — verified the hard way.
 */
export async function checkpoint(): Promise<void> {
  const { db, conn, persisted } = await getDb();
  if (!persisted) return;
  try {
    await conn.query('CHECKPOINT');
    await db.flushFiles();
  } catch (err) {
    log.warn('checkpoint failed', err);
  }
}

/**
 * Converts an Arrow table into plain JS objects, normalising the two types that
 * would otherwise leak into the UI: BigInt (from BIGINT columns) and Arrow's
 * lazily-materialised string views.
 */
export function toRows<T>(table: arrow.Table): T[] {
  const out: T[] = [];
  for (const row of table.toArray()) {
    const obj: Record<string, unknown> = {};
    for (const field of table.schema.fields) {
      const value = (row as Record<string, unknown>)[field.name];
      obj[field.name] =
        typeof value === 'bigint'
          ? Number(value)
          : value === null || value === undefined
            ? null
            : value;
    }
    out.push(obj as T);
  }
  return out;
}

export async function queryRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const { conn } = await getDb();
  if (params.length === 0) return toRows<T>(await conn.query(sql));
  const stmt = await conn.prepare(sql);
  try {
    return toRows<T>(await stmt.query(...params));
  } finally {
    await stmt.close();
  }
}

export async function queryOne<T>(sql: string, params: unknown[] = []): Promise<T | null> {
  return (await queryRows<T>(sql, params))[0] ?? null;
}

export async function exec(sql: string, params: unknown[] = []): Promise<void> {
  await queryRows(sql, params);
}

/** Runs `fn` inside a transaction, rolling back on any throw. */
export async function transaction<T>(fn: () => Promise<T>): Promise<T> {
  const { conn } = await getDb();
  await conn.query('BEGIN TRANSACTION');
  try {
    const result = await fn();
    await conn.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await conn.query('ROLLBACK');
    } catch {
      /* the original error is the interesting one */
    }
    throw err;
  }
}

/** Best-effort size of the OPFS-backed database file, for the stats panel. */
export async function databaseBytes(): Promise<number | null> {
  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle('feed-organizer.db');
    return (await handle.getFile()).size;
  } catch {
    return null;
  }
}
