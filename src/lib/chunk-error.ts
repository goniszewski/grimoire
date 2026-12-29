/**
 * True for the errors browsers raise when a lazily imported chunk cannot be fetched,
 * typically because the app was updated and the old chunk files are gone.
 */
export function isChunkLoadError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "ChunkLoadError") return true;
  return /dynamically imported module|importing a module script failed|loading (css )?chunk [\w-]+ failed/i.test(error.message);
}
