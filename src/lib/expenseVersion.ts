// Saving or deleting an expense sends the version it was changed from, so a
// partner's change made meanwhile is caught, not overwritten. A "conflict"
// caused by this user's own earlier change (an Approve whose new version had
// not reached the phone yet, an edit on another device) is not a real one:
// it is sent again once from the server's current version.
import { errorCode, supabase } from './supabase';

type Head = { version: number; updated_by: string | null; created_by: string | null };

/** The last change to the expense was this user's own (or nobody changed it since they added it). */
export function isOwnChange(row: Pick<Head, 'updated_by' | 'created_by'>, userId: string | null | undefined): boolean {
  if (!userId) return false;
  return row.updated_by ? row.updated_by === userId : row.created_by === userId;
}

/** The expense's current version and who changed it last; null when it is gone or unreachable. */
async function head(id: string): Promise<Head | null> {
  const { data, error } = await supabase.from('expenses').select('version, updated_by, created_by').eq('id', id).maybeSingle();
  return error || !data ? null : (data as Head);
}

/**
 * Deletes an expense; resolves to an error code, or null when it is gone. The
 * user asked for it (and it can be restored for 30 days), so a version that
 * changed meanwhile is not a reason to refuse: it is sent again from the
 * current one. Already gone: nothing left to do.
 */
export async function deleteLatest(id: string, version: number): Promise<string | null> {
  const first = await supabase.rpc('delete_expense', { p_id: id, p_expected_version: version });
  if (!first.error) return null;
  const code = errorCode(first.error);
  if (code === 'not_found') return null;
  if (code !== 'conflict') return code;
  const now = await head(id);
  if (!now) return null;
  const again = await supabase.rpc('delete_expense', { p_id: id, p_expected_version: now.version });
  if (!again.error) return null;
  const code2 = errorCode(again.error);
  return code2 === 'not_found' ? null : code2;
}

/**
 * Saves an edit of an existing expense. On a conflict whose last change was
 * this user's own, sends it once more from the server's version. Resolves to
 * the saved version, or an error code.
 */
export async function saveOwnLatest(
  payload: Record<string, unknown>,
  id: string,
  expectedVersion: number,
  userId: string | null | undefined,
): Promise<{ version: number } | { error: string }> {
  const send = (v: number) => supabase.rpc('save_expense', { p_expense: { ...payload, id }, p_expected_version: v });
  const first = await send(expectedVersion);
  if (!first.error) return { version: (first.data as { version?: number } | null)?.version ?? expectedVersion + 1 };
  const code = errorCode(first.error);
  if (code !== 'conflict') return { error: code };
  const now = await head(id);
  if (!now) return { error: 'not_found' };
  if (!isOwnChange(now, userId)) return { error: 'conflict' };
  const again = await send(now.version);
  if (!again.error) return { version: (again.data as { version?: number } | null)?.version ?? now.version + 1 };
  return { error: errorCode(again.error) };
}
