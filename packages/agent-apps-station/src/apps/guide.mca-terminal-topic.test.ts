/** The MCA's tool tests (`test/unit/terminal-topic.test.ts`), run against `app.teros.guide`. @spec AASTN-REQ-18 */

import { join } from 'node:path';
import { MCA_DIR } from './guide.harness';

await import(join(MCA_DIR, 'test/unit/terminal-topic.test.ts'));
