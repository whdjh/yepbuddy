import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CURSOR_FILE_PATH = path.resolve(process.cwd(), '.cache/supplement-cursor.json');

export function createFileCursorStore(filePath = DEFAULT_CURSOR_FILE_PATH) {
  function loadCursor(totalTargets) {
    if (!Number.isInteger(totalTargets) || totalTargets <= 0) {
      return 0;
    }

    try {
      if (!fs.existsSync(filePath)) {
        return 0;
      }
      const raw = fs.readFileSync(filePath, 'utf8');
      const parsed = JSON.parse(raw);
      const cursor = Number(parsed?.cursor);
      if (Number.isInteger(cursor) && cursor >= 0 && cursor < totalTargets) {
        return cursor;
      }
      return 0;
    } catch {
      return 0;
    }
  }

  function saveCursor(cursor) {
    const dir = path.dirname(filePath);
    fs.mkdirSync(dir, { recursive: true });
    const payload = JSON.stringify(
      {
        cursor,
        updatedAt: new Date().toISOString(),
      },
      null,
      2,
    );
    fs.writeFileSync(filePath, `${payload}\n`, 'utf8');
  }

  return {
    filePath,
    loadCursor,
    saveCursor,
  };
}
