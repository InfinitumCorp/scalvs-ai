# SCALVS.ai MIL

Staff edition of SCALVS.ai. Three agents draft an unclassified course of action, a logistics plan and an intelligence summary. Every product is a draft for commander approval. Approval records a decision. It does not execute the plan.

The commercial product at `/` is unchanged. This edition is a separate page at `/mil/` and is not linked from the commercial shell. Nothing from this edition is sold on the data exchange.

License: Apache-2.0 (`mil/LICENSE`). No GPL or AGPL code is used.

This is not a classified system. It stores only `UNCLASSIFIED` drafts. It refuses weapon employment, fire missions, expenditure rates, person-targeting lists, execution claims, and any request to skip the commander.

## Turn it on

The edition stays off until the operator sets `MIL_ENABLED=1`. On a shared commercial Worker, leave it unset.

| Variable | Purpose |
|---|---|
| `MIL_ENABLED` | `1` to accept drafts. Anything else leaves the API disabled. |
| `MIL_COMMANDER_TOKEN` | Duty token, 16–256 characters, no spaces. Required to decide, to read the audit and to release a package to ODIN. Set with `wrangler secret put`. |
| `ODIN_URL` | `https` origin of ODIN. `http` is accepted only for `localhost` or `127.0.0.1`. No credentials in the URL. |
| `ODIN_TOKEN` | Bearer token SCALVS sends to ODIN. Never logged and never copied into a draft. |
| `ODIN_INGEST_TOKEN` | Bearer token ODIN sends to SCALVS. A different secret from the duty token. |
| `MIL_MODEL_URL` | Optional OpenAI-compatible chat endpoint. Without it, only the template engine runs. |
| `MIL_MODEL` | Optional model name. Default `staff-draft`. |
| `MIL_MODEL_API_KEY` | Optional. Sent as a header, not stored in the draft. |
| `MIL_MODEL_API_KEY_ENV` | Optional name of the env var that holds the key. Upper case. Default `MIL_MODEL_API_KEY`. |

```bash
MIL_ENABLED=1 MIL_COMMANDER_TOKEN='replace-with-a-long-token' npm run dev
# http://localhost:3000/mil/
```

Put secrets in `.dev.vars` or the Worker secret store. Do not commit them.

## Agents

| Agent | Product | What the draft contains |
|---|---|---|
| Course-of-action agent | `coa` | Two or more courses, comparison, staff note. Neither course is selected. |
| Logistics agent | `logistics` | Classes of supply as categories. Quantities, lift and routes are not invented. |
| Intelligence-summary agent | `intel` | Facts quoted from the tasking, separated from assessment. No inferred enemy disposition. |

The template engine (`engine: "template"`) is the default and does not call a model. `engine: "model"` calls the operator endpoint and still has to pass the same checks. A model draft that misses a section, drops the "not an order" line, or includes prohibited material is rejected and not stored.

## Commander gate

| Status | Meaning |
|---|---|
| `draft` | Staff product. Not in front of the commander yet. |
| `pending` | Submitted. Waiting for a decision. |
| `approved` | Commander approved the draft. Terminal. Not an order to execute. |
| `returned` | Commander sent it back. Staff may revise, which makes a new draft. |
| `rejected` | Terminal. |
| `refused` | The tasking was not turned into a product. The tasking text is not stored. |

Rules enforced in the gate, not only in the page:

- A product cannot be approved from `draft`. Staff submit it first.
- The producing agent cannot decide. A commander id cannot be an agent id.
- The duty token is checked before a decision, an audit read or an ODIN release. A missing token is a configuration error (HTTP 503), not a silent allow. A wrong token is HTTP 401.
- Return and reject require a comment.
- Approved and rejected products cannot be revised.
- ODIN carrying a decision uses the same gate. The ingest token proves the packet came from ODIN. It does not make ODIN the commander. The packet still has to name a commander, and the product still has to be `pending`.

The page keeps the duty token in memory for that request. It may remember the commander id and name in `sessionStorage`. It does not store the token.

## ODIN

Schema `scalvs-mil/1`.

SCALVS sends `POST {ODIN_URL origin}/v1/staff-drafts` with `Authorization: Bearer $ODIN_TOKEN`. The JSON body is `kind: "staff-draft"`. It includes the banner, the products and any local decision already recorded. It does not include the token.

ODIN sends `POST /api/mil/odin/ingest` with `Authorization: Bearer $ODIN_INGEST_TOKEN`.

Tasking:

```json
{
  "schema": "scalvs-mil/1",
  "kind": "tasking",
  "odinRef": "odin-task-1",
  "mission": "Delay along the river until the commander decides.",
  "situation": "",
  "constraints": "",
  "commanderIntent": "",
  "products": ["coa", "logistics", "intel"]
}
```

Ingested tasking is drafted with the template engine and stays `draft` until staff submit it.

Decision:

```json
{
  "schema": "scalvs-mil/1",
  "kind": "decision",
  "productId": "mil_0123456789abcdef",
  "commander": { "id": "cdr.1", "name": "Commander One", "role": "commander" },
  "decision": "approved",
  "comment": ""
}
```

`decision` is `approved`, `returned` or `rejected`. If ODIN is down or refuses the package, the draft stays local and is not marked as released.

A browser cannot set `source: "odin"` on `POST /api/mil/drafts`. Only the ingest path can.

## HTTP

| Method | Path | Auth |
|---|---|---|
| GET | `/api/mil` | none (reports enabled, approval mode, ODIN host, no secrets) |
| POST | `/api/mil/drafts` | edition enabled |
| GET | `/api/mil/products` and `/api/mil/products/:id` | edition enabled |
| POST | `/api/mil/products/:id/submit` | edition enabled |
| POST | `/api/mil/products/:id/revise` | edition enabled, and only when status is `returned` |
| POST | `/api/mil/products/:id/decide` | duty token |
| GET | `/api/mil/audit` | duty token |
| POST | `/api/mil/odin/submit` | duty token |
| POST | `/api/mil/odin/ingest` | ingest token |

The commercial API is not paywalled onto these routes. x402 does not apply to `/api/mil`.

## Store

Without a binding, drafts live in the isolate's memory and do not survive a restart. `api/mil-gate.js` exports `MilGate`, a Durable Object that applies the same gate one request at a time. The commercial sync object is separate. To turn the object on, add this to `wrangler.jsonc` when you enable the edition (it is intentionally not applied on the commercial deploy):

```jsonc
{ "name": "MIL_GATE", "class_name": "MilGate" }
```

and a new migration tag:

```jsonc
{ "tag": "v2-mil-gate", "new_sqlite_classes": ["MilGate"] }
```

`worker.js` already exports `MilGate`. Status reports `persistence: "durable"` when the binding is present and `memory` otherwise.

## Package and test

`npm run build` copies `mil/index.html`, `mil/app.js` and `mil/styles.css` to `dist/mil/`. API source and this document are not served as site files. `npm test` includes the MIL tests. `npm run check` syntax-checks `src/mil` and `mil/app.js`.

Before operational use:

- Set the secrets above. Do not commit them.
- Put `/mil` and `/api/mil` behind network access control. Product bodies are readable without the duty token so staff can work; the audit is not.
- Add the Durable Object binding if decisions must survive a restart.
- Keep `MIL_ENABLED` unset on any public commercial deployment that should not serve the edition.
