import type { InstalledBrand } from '../core/shared/config'
import type { RecordsTemplate } from '../ui/records/schema/template-fields'

// Keep this module public and source-controlled. It is imported by the browser.
export const installedBrand: InstalledBrand | undefined = undefined
export const ownerTemplates: readonly RecordsTemplate[] = []
