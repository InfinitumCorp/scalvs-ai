// SPDX-License-Identifier: Apache-2.0
// One Durable Object for the MIL commander gate. Requests are applied one at
// a time, so a decision and a revision cannot pass each other. The commercial
// sync object is a different class and is not used here.

import { emptyState, reduce } from '../src/mil/service.js';

export class MilGate {
  constructor(state) {
    this.storage = state.storage;
  }

  async fetch(request) {
    let action;
    try { action = await request.json(); } catch {
      return Response.json({ result: null, error: { code: 'bad_json', error: 'Body must be JSON.' }, status: 400 });
    }
    const stored = await this.storage.get('state');
    const out = reduce(stored ?? emptyState(), action);
    if (out.write) await this.storage.put('state', out.state);
    return Response.json({ result: out.result, error: out.error, status: out.status });
  }
}
