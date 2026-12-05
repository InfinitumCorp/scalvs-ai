# Vendored: inf512-v1 reference library

Source: repo `InfinitumCorp/infinitum-crypto`, branch `feat/inf512-v1`
Upstream commit: `6d7b7751354059ee594cf3635e9cdf07780da371` ("Add README and SECURITY-ENCRYPTION.md")

Vendored files (this directory):
- `format.ts` — byte-identical to upstream `src/format.ts` (frozen envelope).
- `node.ts`   — byte-identical to upstream `src/node.ts`.
- `web.ts`    — byte-identical to upstream `src/web.ts`.
- `index.ts`  — byte-identical to upstream `src/index.ts`.
- `vectors/inf512-v1.json` is NOT copied here; tests read the canonical copy at
  `tests/inf512-vectors.json`, which is byte-identical to upstream `vectors/inf512-v1.json`.

Deliberate deviation (only one): import specifiers use `.ts` extensions
(`./format.ts`, `./node.ts`, `./web.ts`) instead of `.js`. Upstream compiles TS
to JS with tsc; this repo runs TypeScript directly via Node's built-in type
stripping (`--experimental-strip-types` is default-on in Node >= 22.18 / 23+;
CI uses Node 22, local dev 26), which requires the real file extension.
No statement or byte of library logic was changed, so the frozen envelope and
the vectors remain the contract.

Upstream `SECURITY-ENCRYPTION.md` and `README.md`: see that repository for the
authoritative scope notes; this repo's own `SECURITY-ENCRYPTION.md` documents
how scalvs-ai applies it.

Argon2id lives in `node.ts` but is not used by this product (no password-derived
keys). XTS (`sealXts`/`openXts`) is vendored unchanged and exercised by vectors
tests in Node, but scalvs-ai persists only small KV values and browser
localStorage — there are no files, volumes or local DBs here, so production
code paths use GCM only.
