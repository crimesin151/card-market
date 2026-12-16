export function shouldAutoPushSchema(
  missingTables: readonly string[],
  publicTables: readonly string[],
  hasSupabaseConnection: boolean,
): boolean {
  return missingTables.length > 0 &&
    publicTables.length === 0 &&
    hasSupabaseConnection;
}
