import pg from "pg";

const sourceUrl = process.env.CARD_MARKET_RESTORE_SOURCE_URL;
const appUrl = process.env.DATABASE_URL;

async function readColumns(connectionString) {
  const client = new pg.Client({ connectionString, connectionTimeoutMillis: 12_000, query_timeout: 20_000 });
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const result = await client.query(`
      SELECT table_name, column_name, data_type, udt_name, is_nullable,
             column_default IS NOT NULL AS has_default
      FROM information_schema.columns
      WHERE table_schema = 'public'
      ORDER BY table_name, ordinal_position
    `);
    await client.query("COMMIT");
    const tables = new Map();
    for (const row of result.rows) {
      if (!tables.has(row.table_name)) tables.set(row.table_name, new Map());
      tables.get(row.table_name).set(row.column_name, {
        dataType: row.data_type,
        udtName: row.udt_name,
        nullable: row.is_nullable === "YES",
        hasDefault: Boolean(row.has_default),
      });
    }
    return tables;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw Object.assign(new Error("Database schema inspection failed."), {
      code: error?.code ?? null,
      errorName: error?.name ?? "Error",
    });
  } finally {
    await client.end().catch(() => {});
  }
}

if (!sourceUrl || !appUrl) {
  console.log(JSON.stringify({
    sourceConfigured: Boolean(sourceUrl),
    appDatabaseConfigured: Boolean(appUrl),
    inspected: false,
  }));
  process.exitCode = 2;
} else {
  const [source, app] = await Promise.all([readColumns(sourceUrl), readColumns(appUrl)]);
  const sourceOnlyTables = [...source.keys()].filter((table) => !app.has(table)).sort();
  const appOnlyTables = [...app.keys()].filter((table) => !source.has(table)).sort();
  const commonTables = [...source.keys()].filter((table) => app.has(table)).sort();
  const differences = [];

  for (const table of commonTables) {
    const sourceColumns = source.get(table);
    const appColumns = app.get(table);
    const sourceOnlyColumns = [...sourceColumns.keys()].filter((column) => !appColumns.has(column));
    const appOnlyColumns = [...appColumns.keys()].filter((column) => !sourceColumns.has(column));
    const changedColumns = [...sourceColumns.keys()]
      .filter((column) => appColumns.has(column))
      .filter((column) => (
        sourceColumns.get(column).dataType !== appColumns.get(column).dataType
        || sourceColumns.get(column).udtName !== appColumns.get(column).udtName
      ))
      .map((column) => ({
        column,
        sourceType: sourceColumns.get(column).udtName,
        appType: appColumns.get(column).udtName,
      }));
    const requiredAppOnly = appOnlyColumns
      .filter((column) => !appColumns.get(column).nullable && !appColumns.get(column).hasDefault);
    if (sourceOnlyColumns.length || appOnlyColumns.length || changedColumns.length) {
      differences.push({
        table,
        sourceOnlyColumns,
        appOnlyColumns: appOnlyColumns.map((column) => ({
          column,
          nullable: appColumns.get(column).nullable,
          hasDefault: appColumns.get(column).hasDefault,
        })),
        requiredAppOnlyColumns: requiredAppOnly,
        changedColumns,
      });
    }
  }

  console.log(JSON.stringify({
    sourceTableCount: source.size,
    appTableCount: app.size,
    sourceOnlyTables,
    appOnlyTables,
    commonTableCount: commonTables.length,
    differences,
  }, null, 2));
}