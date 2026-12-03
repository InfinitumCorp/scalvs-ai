/* Public Amplitude API key (not the Secret key). Boots the vendored Browser SDK.
 * Off switches, same as the Mixpanel boot (scripts/mixpanel-vendor/init.mjs): Global Privacy Control
 * (navigator.globalPrivacyControl === true) or window.__INFINITUM_AMPLITUDE_OFF__ = true means no SDK start. */
if (typeof initInfinitumAmplitude === "function" &&
    !(typeof window !== "undefined" && window.__INFINITUM_AMPLITUDE_OFF__) &&
    !(typeof navigator !== "undefined" && navigator.globalPrivacyControl === true)) {
  initInfinitumAmplitude('756c0bc80c5cb27386bfd7b2b13196c8');
}
