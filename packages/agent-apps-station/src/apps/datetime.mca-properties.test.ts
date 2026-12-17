/** The MCA's property tests (`test/unit/datetime.properties.test.ts`), run against `app.teros.datetime`. @spec AASTN-REQ-17 */

import { join } from 'node:path';
import { MCA_DIR } from './datetime.harness';

await import(join(MCA_DIR, 'test/unit/datetime.properties.test.ts'));
