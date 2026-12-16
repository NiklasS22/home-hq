/** Whether the onboarding checklist was dismissed, per account and browser. */
import { keycloak } from '../../lib/auth';

export const OPEN_EVENT = 'hq:onboarding-open';
const dismissedKey = () => `hq.onboarding.dismissed.${keycloak().subject ?? 'unknown'}`;

export function isDismissed() {
  try { return localStorage.getItem(dismissedKey()) === '1'; } catch { return false; }
}
export function setDismissed(v: boolean) {
  try { if (v) localStorage.setItem(dismissedKey(), '1'); else localStorage.removeItem(dismissedKey()); } catch { /* storage blocked */ }
}

/** Opens the onboarding checklist again (Setup > Overview), even after "Don't show again". */
export function reopenOnboarding() {
  setDismissed(false);
  window.dispatchEvent(new Event(OPEN_EVENT));
}

