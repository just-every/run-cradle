import { AdmissionError } from '../../admission/errors'
import { trustedPredicate } from '../../admission/sql.server'

const interfaceExportOmission = 'Published interface pages and their version histories are excluded.'
const interfacesExist = 'EXISTS (SELECT 1 FROM record_interface_versions WHERE app_id = ?)'

export async function interfaceExportCustody(db: D1Database, appId: string, complete: boolean) {
  const row = await db.prepare(`SELECT ${interfacesExist} AS present`).bind(appId).first<{ present: number }>()
  if (!row) throw new Error('Interface export custody could not be read.')
  const { present } = row
  if (complete && present) {
    throw new AdmissionError('validation', 'Complete base JSON cannot carry published interface pages or their version histories. Use the installation archive to preserve them.')
  }
  return {
    guard: trustedPredicate(`${interfacesExist} = ?`, [appId, present]),
    omissions: present ? [interfaceExportOmission] : [],
  }
}
