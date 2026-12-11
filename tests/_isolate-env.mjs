// Preloaded by `npm test` (node --import) into every test process.
// The tests script their own model providers. A real key on the developer's
// machine (GEMINI_API_KEY, ANTHROPIC_API_KEY, ...) would otherwise make /api/run
// and /api/forecast call the live service: tests then hang on the network,
// fail with 502 instead of the expected demo-mode 503, and spend real quota.
// Set SCALVS_TEST_LIVE=1 to keep the host environment as it is.
if (process.env.SCALVS_TEST_LIVE !== '1') {
  const HOST_AI_ENV = [
    'AI_PROVIDERS_FILE', 'AI_PROVIDERS_JSON',
    'ANTHROPIC_API_KEY', 'ANTHROPIC_BASE_URL',
    'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GEMINI_FAST_MODEL', 'GEMINI_SMART_MODEL', 'GEMINI_MODELS_JSON',
    'OPEN_WEIGHTS_KEY', 'OPEN_WEIGHTS_URL', 'OPEN_WEIGHTS_MODEL', 'OPEN_WEIGHTS_THINK_MODEL', 'OPEN_WEIGHTS_REDACT',
    'CONJURE_URL', 'CONJURE_TOKEN', 'CONJURE_PRODUCT_KEY',
    'MIROFISH_URL', 'MIROFISH_TOKEN',
    'OPENCLAW_URL', 'OPENCLAW_TOKEN', 'OPENCLAW_AGENT', 'OPENCLAW_MODEL',
    'SCALVS_MODEL', 'WORKERS_AI_MODEL',
    'EXA_API_KEY', 'LANGFUSE_PUBLIC_KEY', 'LANGFUSE_SECRET_KEY', 'LANGFUSE_BASE_URL',
    'CUMULUS_DRIVE_URL', 'X402_PAY_TO',
  ];
  for (const name of HOST_AI_ENV) delete process.env[name];
}
