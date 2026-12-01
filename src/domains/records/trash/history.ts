import type { Ref, RevisionRef } from '../../../contracts/primitives'

type TrashHistory = {
  revisions: RevisionRef[]
  effects: string | null
}

export type TrashRecordResult = TrashHistory & { deleted: Ref; trashUntil: string }
export type RestoreRecordResult = TrashHistory & { root: Ref; restored: Ref[] }
