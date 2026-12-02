/**
 * Buyer-owned configuration for this Cradle deployment.
 *
 * The public run site uses `seedConfig`. Set installation branding and record
 * templates in `installation.ts` for a business's own workspace; without them the
 * installation takes the name `rer setup` saved in `src/branding.json`.
 */
import type { SeedConfig } from '../core/shared/config'
import { installedBrand } from './installation.ts'
import branding from '../branding.json' with { type: 'json' }

export const seedConfig: SeedConfig = {
  workspaceName: 'Cradle workspace',
  landingMessage: 'Your records, views and business applications in one private workspace.',
  productName: 'Cradle',
  showPoweredByCredit: true,
  enableRepairs: false,
}

if (installedBrand && !/^#[0-9a-f]{6}$/i.test(installedBrand.accent)) {
  throw new Error('The installed brand accent must be #rrggbb.')
}

export const installedSeedConfig: SeedConfig = installedBrand ? {
  ...seedConfig,
  productName: installedBrand.name,
  workspaceName: installedBrand.name,
  installedBrand,
} : { ...seedConfig, productName: branding.name }
