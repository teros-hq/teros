import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TELEGRAM_APP_DATA_DIR = mkdtempSync(join(tmpdir(), 'mca-telegram-test-'));
