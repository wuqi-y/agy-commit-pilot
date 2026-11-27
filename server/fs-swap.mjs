import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';

const FALLBACK_ERROR_CODES = new Set(['EBUSY', 'EPERM', 'EACCES', 'EXDEV', 'ENOTEMPTY']);

export function sha256Bytes(buf) {
  return createHash('sha256').update(buf).digest('hex');
}

function isFallbackRenameError(err) {
  if (err && FALLBACK_ERROR_CODES.has(err.code)) return true;
  const msg = String(err?.message || '');
  return /\b(EBUSY|EPERM|EACCES|EXDEV|ENOTEMPTY)\b/i.test(msg);
}

function writeFileOverwriting(srcPath, dstPath) {
  const buf = readFileSync(srcPath);
  if (existsSync(dstPath)) {
    try {
      const existing = readFileSync(dstPath);
      if (existing.equals(buf)) return;
    } catch {
      // Proceed to overwrite.
    }
  }

  mkdirSync(dirname(dstPath), { recursive: true });
  const tmpPath = join(dirname(dstPath), `.tmp-${randomUUID()}`);
  try {
    writeFileSync(tmpPath, buf);
    try {
      renameSync(tmpPath, dstPath);
    } catch (renameErr) {
      if (!isFallbackRenameError(renameErr)) throw renameErr;
      writeFileSync(dstPath, buf);
    }
  } finally {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup errors.
    }
  }
}

function copyTreeInPlace(srcDir, dstDir) {
  mkdirSync(dstDir, { recursive: true });
  for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === '.DS_Store') continue;
    const srcPath = join(srcDir, entry.name);
    const dstPath = join(dstDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeInPlace(srcPath, dstPath);
    } else if (entry.isFile() || entry.isSymbolicLink()) {
      writeFileOverwriting(srcPath, dstPath);
    }
  }
}

export function replaceDirectorySafely({
  sourceDir,
  targetDir,
  backupDir,
  previousManifest = null,
  verifyFiles = [],
  renameSyncImpl = renameSync
}) {
  const targetExists =
    existsSync(targetDir) ||
    (() => {
      try {
        lstatSync(targetDir);
        return true;
      } catch {
        return false;
      }
    })();

  let movedOldToBackup = false;
  let usedInPlaceSync = false;

  try {
    try {
      if (targetExists) {
        const st = lstatSync(targetDir);
        if (st.isSymbolicLink()) {
          unlinkSync(targetDir);
        } else {
          mkdirSync(dirname(backupDir), { recursive: true });
          renameSyncImpl(targetDir, backupDir);
          movedOldToBackup = true;
        }
      }

      mkdirSync(dirname(targetDir), { recursive: true });
      renameSyncImpl(sourceDir, targetDir);
    } catch (err) {
      if (!isFallbackRenameError(err)) {
        throw err;
      }

      // If target was already moved to backup before EXDEV on sourceDir -> targetDir, restore first or sync directly.
      if (movedOldToBackup && !existsSync(targetDir) && existsSync(backupDir)) {
        try {
          renameSyncImpl(backupDir, targetDir);
          movedOldToBackup = false;
        } catch {
          // If restoring via rename also fails, copyTreeInPlace will repopulate targetDir from sourceDir.
        }
      }

      usedInPlaceSync = true;
      if (existsSync(targetDir) && !existsSync(backupDir)) {
        mkdirSync(dirname(backupDir), { recursive: true });
        try {
          cpSync(targetDir, backupDir, { recursive: true, dereference: true });
        } catch {
          // Best-effort backup when some handles are busy.
        }
      }

      copyTreeInPlace(sourceDir, targetDir);

      // Clean up obsolete files from the previous manifest that are absent in the new bundle.
      const keepSet = new Set(verifyFiles.map((f) => f.path));
      if (Array.isArray(previousManifest?.files)) {
        for (const prev of previousManifest.files) {
          if (!prev?.path || keepSet.has(prev.path)) continue;
          if (existsSync(join(sourceDir, prev.path))) continue;
          const stalePath = join(targetDir, prev.path);
          try {
            if (existsSync(stalePath)) unlinkSync(stalePath);
          } catch {
            // Ignore locked stale files.
          }
        }
      }
    }

    for (const f of verifyFiles) {
      const target = join(targetDir, f.path);
      if (!existsSync(target) || sha256Bytes(readFileSync(target)) !== f.sha256) {
        throw new Error(`文件校验失败：${f.path}`);
      }
    }

    if (existsSync(backupDir)) {
      try {
        rmSync(backupDir, { recursive: true, force: true });
      } catch {
        // Ignore backup cleanup errors if Windows holds a transient lock.
      }
    }

    return { strategy: usedInPlaceSync ? 'in-place-sync' : 'atomic-rename' };
  } catch (err) {
    if (movedOldToBackup && existsSync(backupDir) && !existsSync(targetDir)) {
      try {
        renameSyncImpl(backupDir, targetDir);
      } catch {
        try {
          copyTreeInPlace(backupDir, targetDir);
        } catch {
          // Ignore rollback failure.
        }
      }
    } else if (usedInPlaceSync && existsSync(backupDir)) {
      try {
        copyTreeInPlace(backupDir, targetDir);
      } catch {
        // Ignore rollback failure.
      }
    }
    throw err;
  }
}
