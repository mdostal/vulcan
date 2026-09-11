import { promises as fs } from 'fs';
import path from 'path';

export async function atomicWriteWithBackup(filePath: string, content: string): Promise<void> {
  const dir = path.dirname(filePath);
  const name = path.basename(filePath);
  const tempPath = path.join(
    dir,
    `.${name}.tmp-${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const backupPath = filePath + '.bak';

  let backedUp = false;
  try {
    await fs.copyFile(filePath, backupPath);
    backedUp = true;
  } catch (e: unknown) {
    if (
      typeof e === 'object' &&
      e !== null &&
      'code' in e &&
      (e as Record<string, unknown>).code !== 'ENOENT'
    )
      throw e;
  }

  try {
    await fs.writeFile(tempPath, content, 'utf8');
    await fs.rename(tempPath, filePath);
  } catch (e: unknown) {
    if (backedUp) {
      try {
        await fs.copyFile(backupPath, filePath);
      } catch (restoreErr) {
        throw new Error(
          `Write failed and rollback failed: ${(e as Error).message} (restore error: ${(restoreErr as Error).message})`
        );
      }
    }
    throw e;
  } finally {
    await fs.unlink(tempPath).catch(() => {});
    if (backedUp) await fs.unlink(backupPath).catch(() => {});
  }
}
