// Whether a build may send people to an external payment page (Stripe Checkout or the Stripe portal) for
// a paid plan. Store rules (section 4): no external payment links for digital goods inside iOS apps unless
// Apple's current rules allow it in that storefront. Pure logic, no DOM and no network. Nothing calls it yet:
// wiring it into startCheckout and openPortal (src/billing.js) and the Earnings view is a behaviour change
// that waits on William's decision (StoreKit in-app purchase, or hiding paid plans in the iOS build).

// Platforms whose store rules forbid external checkout for digital goods. 'ios' covers iPhone, iPad and
// the Mac build that uses the same rules.
export const EXTERNAL_CHECKOUT_BLOCKED_PLATFORMS = ['ios'];

// True when an external Stripe checkout or portal link may be opened on this platform.
// Unknown or missing platforms are treated as web (allowed); the iOS shell must pass its platform explicitly.
export function externalCheckoutAllowed(platform) {
  const p = typeof platform === 'string' ? platform.trim().toLowerCase() : '';
  return !EXTERNAL_CHECKOUT_BLOCKED_PLATFORMS.includes(p);
}
