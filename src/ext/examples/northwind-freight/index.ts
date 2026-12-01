import type { InstalledBrand } from '../../../core/shared/config'
import { newField, templateFields, type RecordsTemplate } from '../../../ui/records/schema/template-fields.ts'

export const installedBrand: InstalledBrand = {
  name: 'Northwind Freight',
  accent: '#1b5276',
  description: 'Sign in to coordinate pickups, dispatch loads and track deliveries across Ohio.',
}

export const ownerTemplates: readonly RecordsTemplate[] = [{
  id: 'northwind-loads',
  name: 'Freight dispatch',
  description: 'Plan regional loads, record trailer requirements and track dispatch status.',
  tables(appId) {
    const { table, select } = templateFields(appId)
    const equipment = { ...select('Equipment type', ['Dry van', 'Refrigerated', 'Flatbed']), required: true }
    const status = select('Dispatch status', ['Awaiting dispatch', 'Dispatched', 'In transit', 'Delivered', 'Cancelled'])
    return [table('Loads', [
      { ...newField('Load reference'), required: true, unique: true },
      { ...newField('Origin'), required: true },
      { ...newField('Destination'), required: true },
      newField('Pickup date', 'date'),
      equipment,
      { ...status, defaultValue: status.options[0]!.id, required: true },
    ])]
  },
}]
