/**
 * Buyer-owned configuration for this Cradle deployment.
 *
 * `workspaceName` is the fallback until setup saves the workspace name.
 * `signInMessage` is optional operator guidance. `landingMessage` is run-site copy.
 */
import type { SeedConfig } from '../core/shared/config'

export const seedConfig: SeedConfig = {
  workspaceName: 'Cradle workspace',
  landingMessage: 'Your records, views and business applications in one private workspace.',
  productName: 'Cradle',
  showPoweredByCredit: true,
  enableRepairs: false,
}
