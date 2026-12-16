import { spawnSync } from "node:child_process";
import { chmod, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pg from "pg";

process.umask(0o077);

const sourceUrl = process.env.CARD_MARKET_RESTORE_SOURCE_URL;
const appUrl = process.env.DATABASE_URL;
const runId = `${Date.now()}-${process.pid}`;
const servicePath = path.join(os.tmpdir(), `card-market-restore-${runId}.conf`);
const appBackupPath = path.join(os.tmpdir(), `card-market-app-before-restore-${runId}.dump`);
const sourceDataPath = path.join(os.tmpdir(), `card-market-production-data-${runId}.sql`);
let stage = "configuration";
let sourceSnapshotClient;
let appBackupCreated = false;

class RestoreFailure extends Error {
  constructor(stageName, code = null) {
    super("Restore operation failed.");
    this.stageName = stageName;
    this.code = code;
  }
}

const quoteIdentifier = (value) => `"${String(value).replaceAll('"', '""')}"`;
const qualifiedTable = (schema, table) => `${quoteIdentifier(schema)}.${quoteIdentifier(table)}`;
const serviceValue = (value) => `"${String(value)
  .replaceAll("\\", "\\\\")
  .replaceAll('"', '\\"')
  .replaceAll("\r", "\\r")
  .replaceAll("\n", "\\n")}"`;

function parsePostgresUrl(raw) {
  const url = new URL(raw);
  if (!["postgres:", "postgresql:"].includes(url.protocol)) {
    throw new RestoreFailure("connection-url", "unsupported_protocol");
  }
  const database = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  if (!url.hostname || !database) {
    throw new RestoreFailure("connection-url", "missing_host_or_database");
  }
  return {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: url.port || "5432",
    dbname: database,
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    query: url.searchParams,
  };
}

function connectionEndpointKey(raw) {
  const parsed = parsePostgresUrl(raw);
  return `${parsed.host.toLowerCase()}|${parsed.port}|${parsed.dbname}`;
}

function writeServiceSection(name, raw) {
  const parsed = parsePostgresUrl(raw);
  const values = {
    host: parsed.host,
    port: parsed.port,
    dbname: parsed.dbname,
    application_name: "card-market-restore",
  };
  if (parsed.user) values.user = parsed.user;
  if (parsed.password) values.password = parsed.password;

  const allowedParameters = [
    "sslmode",
    "sslrootcert",
    "sslcert",
    "sslkey",
    "sslpassword",
    "sslcrl",
    "sslcrldir",
    "gssencmode",
    "connect_timeout",
    "options",
    "target_session_attrs",
    "channel_binding",
    "keepalives",
    "keepalives_idle",
    "keepalives_interval",
    "keepalives_count",
    "tcp_user_timeout",
  ];
  for (const key of allowedParameters) {
    const value = parsed.query.get(key);
    if (value !== null) values[key] = value;
  }
  return `[${name}]\n${Object.entries(values)
    .map(([key, value]) => `${key}=${serviceValue(value)}`)
    .join("\n")}\n`;
}

async function createServiceFile() {
  const contents = [
    writeServiceSection("restore_source", sourceUrl),
    writeServiceSection("restore_app", appUrl),
  ].join("\n");
  await writeFile(servicePath, contents, { mode: 0o600 });
  await chmod(servicePath, 0o600);
}

function runPgTool(tool, args, timeout = 300_000) {
  const result = spawnSync(tool, args, {
    env: { ...process.env, PGSERVICEFILE: servicePath },
    encoding: "utf8",
    timeout,
    maxBuffer: 4 * 1024 * 1024,
    stdio: ["ignore", "ignore", "pipe"],
  });
  if (result.error) {
    throw new RestoreFailure(stage, result.error.code ?? "process_error");
  }
  if (result.status !== 0) {
    throw new RestoreFailure(stage, `exit_${result.status ?? result.signal ?? "unknown"}`);
  }
  return result;
}

async function inspectDatabase(connectionString) {
  const client = new pg.Client({
    connectionString,
    connectionTimeoutMillis: 15_000,
    query_timeout: 60_000,
  });
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const columnsResult = await client.query(`
      SELECT table_name, column_name, data_type, udt_name, is_nullable,
             column_default IS NOT NULL AS has_default
      FROM information_schema.columns
      WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position
    `);
    const tablesResult = await client.query(`
      SELECT cls.relname AS table_name
      FROM pg_catalog.pg_class cls
      JOIN pg_catalog.pg_namespace ns ON ns.oid = cls.relnamespace
      WHERE cls.relkind IN ('r', 'p') AND ns.nspname = 'public'
      ORDER BY cls.relname
    `);
    const tables = new Set(tablesResult.rows.map((row) => String(row.table_name)));
    const columns = new Map();
    for (const row of columnsResult.rows) {
      const table = String(row.table_name);
      if (!columns.has(table)) columns.set(table, new Map());
      columns.get(table).set(String(row.column_name), {
        dataType: String(row.data_type),
        udtName: String(row.udt_name),
        nullable: row.is_nullable === "YES",
        hasDefault: Boolean(row.has_default),
      });
    }
    await client.query("COMMIT");
    return { tables, columns };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw new RestoreFailure("schema-preflight", error?.code ?? "database_error");
  } finally {
    await client.end().catch(() => {});
  }
}

function compareSchemas(source, app) {
  const sourceOnlyTables = [...source.tables].filter((table) => !app.tables.has(table));
  if (sourceOnlyTables.length) {
    throw new RestoreFailure("schema-preflight", "source_tables_missing_in_app");
  }
  const mismatches = [];
  for (const table of source.tables) {
    const sourceColumns = source.columns.get(table) ?? new Map();
    const appColumns = app.columns.get(table) ?? new Map();
    for (const [column, sourceInfo] of sourceColumns) {
      const appInfo = appColumns.get(column);
      if (!appInfo || sourceInfo.dataType !== appInfo.dataType || sourceInfo.udtName !== appInfo.udtName) {
        mismatches.push(`${table}.${column}`);
      }
    }
    for (const [column, appInfo] of appColumns) {
      if (!sourceColumns.has(column) && !appInfo.nullable && !appInfo.hasDefault) {
        mismatches.push(`${table}.${column}:required_app_column`);
      }
    }
  }
  if (mismatches.length) {
    throw new RestoreFailure("schema-preflight", "incompatible_columns");
  }
  return [...app.tables].filter((table) => !source.tables.has(table));
}

async function hasRows(client, table) {
  const result = await client.query(
    `SELECT EXISTS (SELECT 1 FROM ${qualifiedTable("public", table)} LIMIT 1) AS has_rows`,
  );
  return Boolean(result.rows[0]?.has_rows);
}

async function appOnlyTablesAreEmpty(appOnlyTables) {
  if (!appOnlyTables.length) return true;
  const client = new pg.Client({
    connectionString: appUrl,
    connectionTimeoutMillis: 15_000,
    query_timeout: 60_000,
  });
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    for (const table of appOnlyTables) {
      if (await hasRows(client, table)) {
        await client.query("ROLLBACK");
        return false;
      }
    }
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw new RestoreFailure("app-only-table-check", error?.code ?? "database_error");
  } finally {
    await client.end().catch(() => {});
  }
}

async function startSourceSnapshot(sourceSchema) {
  sourceSnapshotClient = new pg.Client({
    connectionString: sourceUrl,
    connectionTimeoutMillis: 15_000,
    query_timeout: 120_000,
  });
  try {
    await sourceSnapshotClient.connect();
    await sourceSnapshotClient.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await sourceSnapshotClient.query("SELECT pg_export_snapshot() AS snapshot_id");
    const snapshotId = String(result.rows[0]?.snapshot_id ?? "");
    if (!snapshotId) throw new RestoreFailure("source-snapshot", "snapshot_unavailable");
    const counts = new Map();
    for (const table of sourceSchema.tables) {
      const result = await sourceSnapshotClient.query(
        `SELECT count(*)::text AS row_count FROM ${qualifiedTable("public", table)}`,
      );
      counts.set(table, BigInt(result.rows[0].row_count));
    }
    return { snapshotId, counts };
  } catch (error) {
    await sourceSnapshotClient.query("ROLLBACK").catch(() => {});
    if (error instanceof RestoreFailure) throw error;
    throw new RestoreFailure("source-snapshot", error?.code ?? "database_error");
  }
}

async function readAppRowCounts(tables) {
  const client = new pg.Client({
    connectionString: appUrl,
    connectionTimeoutMillis: 15_000,
    query_timeout: 120_000,
  });
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const counts = new Map();
    for (const table of tables) {
      const result = await client.query(
        `SELECT count(*)::text AS row_count FROM ${qualifiedTable("public", table)}`,
      );
      counts.set(table, BigInt(result.rows[0].row_count));
    }
    await client.query("COMMIT");
    return counts;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw new RestoreFailure("post-restore-validation", error?.code ?? "database_error");
  } finally {
    await client.end().catch(() => {});
  }
}

async function rollbackAppFromBackup() {
  stage = "automatic-rollback";
  runPgTool("pg_restore", [
    "--dbname=service=restore_app",
    "--clean",
    "--if-exists",
    "--no-owner",
    "--no-acl",
    "--exit-on-error",
    "--single-transaction",
    appBackupPath,
  ]);
}

async function main() {
  if (!sourceUrl || !appUrl) {
    throw new RestoreFailure("configuration", "source_or_app_database_missing");
  }
  if (connectionEndpointKey(sourceUrl) === connectionEndpointKey(appUrl)) {
    throw new RestoreFailure("endpoint-safety-check", "source_matches_app_database");
  }

  await createServiceFile();
  stage = "schema-preflight";
  const [sourceSchema, appSchema] = await Promise.all([
    inspectDatabase(sourceUrl),
    inspectDatabase(appUrl),
  ]);
  const appOnlyTables = compareSchemas(sourceSchema, appSchema);
  if (!(await appOnlyTablesAreEmpty(appOnlyTables))) {
    throw new RestoreFailure("app-only-table-check", "app_only_table_has_data");
  }

  stage = "app-backup";
  runPgTool("pg_dump", [
    "--dbname=service=restore_app",
    "--format=custom",
    "--no-owner",
    "--no-acl",
    "--file",
    appBackupPath,
  ]);
  const backupBytes = (await stat(appBackupPath)).size;
  if (backupBytes <= 0) throw new RestoreFailure("app-backup", "empty_backup");
  appBackupCreated = true;
  runPgTool("pg_restore", ["--list", appBackupPath]);

  stage = "source-data-dump";
  const { snapshotId, counts: sourceCounts } = await startSourceSnapshot(sourceSchema);
  runPgTool("pg_dump", [
    "--dbname=service=restore_source",
    "--format=plain",
    "--data-only",
    "--schema=public",
    "--no-owner",
    "--no-acl",
    `--snapshot=${snapshotId}`,
    "--file",
    sourceDataPath,
  ]);
  const sourceBytes = (await stat(sourceDataPath)).size;
  if (sourceBytes <= 0) throw new RestoreFailure("source-data-dump", "empty_source_dump");
  await sourceSnapshotClient.query("COMMIT");
  await sourceSnapshotClient.end();
  sourceSnapshotClient = undefined;

  stage = "data-restore";
  const truncateTables = [...appSchema.tables]
    .filter((table) => !/migrations?/i.test(table))
    .sort()
    .map((table) => qualifiedTable("public", table));
  if (!truncateTables.length) throw new RestoreFailure("data-restore", "no_app_tables_found");
  const truncateSql = `TRUNCATE TABLE ${truncateTables.join(", ")} RESTART IDENTITY CASCADE`;
  runPgTool("psql", [
    "--no-psqlrc",
    "--set=ON_ERROR_STOP=1",
    "--single-transaction",
    "--quiet",
    "--dbname=service=restore_app",
    "--command",
    truncateSql,
    "--file",
    sourceDataPath,
  ]);

  stage = "post-restore-validation";
  const appCounts = await readAppRowCounts(sourceSchema.tables);
  const mismatches = sourceSchema.tables.filter(
    (table) => appCounts.get(table) !== sourceCounts.get(table),
  );
  const emptyAppOnly = await appOnlyTablesAreEmpty(appOnlyTables);
  if (mismatches.length || !emptyAppOnly) {
    await rollbackAppFromBackup();
    throw new RestoreFailure(
      "post-restore-validation",
      mismatches.length ? "row_count_mismatch_rolled_back" : "app_only_table_not_empty_rolled_back",
    );
  }

  console.log(JSON.stringify({
    success: true,
    destination: "current app database",
    sourceAndDestinationDistinct: true,
    sourceTablesRestored: sourceSchema.tables.size,
    appOnlyTablesLeftEmpty: appOnlyTables.length,
    rowCountsMatchSourceSnapshot: true,
    appSchemaPreserved: true,
    sourceDumpBytes: sourceBytes,
    preRestoreBackup: { created: true, bytes: backupBytes, path: appBackupPath },
  }, null, 2));
}

try {
  await main();
} catch (error) {
  if (sourceSnapshotClient) {
    await sourceSnapshotClient.query("ROLLBACK").catch(() => {});
    await sourceSnapshotClient.end().catch(() => {});
  }
  console.log(JSON.stringify({
    success: false,
    stage: error?.stageName ?? stage,
    errorCode: error?.code ?? null,
    appBackupCreated: appBackupCreated,
    appBackupPath: appBackupCreated ? appBackupPath : undefined,
  }, null, 2));
  process.exitCode = 1;
} finally {
  await rm(servicePath, { force: true }).catch(() => {});
  await rm(sourceDataPath, { force: true }).catch(() => {});
}