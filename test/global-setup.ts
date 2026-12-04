import { setupDatabase } from '../src/db/setup.js';
import { ADMIN_URL, AGENT_PASSWORD, TEST_MASKING_KEY } from './helpers/db.js';

export default async function setup(): Promise<void> {
  await setupDatabase({ adminUrl: ADMIN_URL, agentPassword: AGENT_PASSWORD, maskingKey: TEST_MASKING_KEY });
}
