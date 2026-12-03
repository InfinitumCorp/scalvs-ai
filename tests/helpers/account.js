// Stores a connector record for an owner the way api/_vault.js does, so the account test can see it erased.
import { saveRecord } from '../../api/_vault.js';
export const sealRecordForTest = (env, owner) => saveRecord(env, owner, { connections: { demo: { name: 'Demo' } }, custom: [] });
