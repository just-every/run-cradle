import type { CellValue, Ref } from '../../contracts/primitives';
import type { RequestContext } from '../authority/ports';
import type { SqlPredicate, SqlMutation } from '../admission/ports';
import { AdmissionError } from '../admission/errors';
import type { AttachmentMember } from '../../contracts/primitives';
import type { EntityDescriptor } from './descriptors.server';

export type PreparedAttachmentCopy = { fileId:string; guards:SqlPredicate[]; mutations:SqlMutation[]; discard():Promise<void> }
export type RecordAttachmentPort = {
    readable(ctx: RequestContext, fileId: string, subject: Ref, fieldId: string): Promise<boolean>;
    prepareLink(ctx: RequestContext, fileId: string, subject: Ref, fieldId: string): Promise<SqlPredicate[]>;
    prepareStagedLink?(ctx: RequestContext, fileId: string, subject: Ref, fieldId: string): Promise<{ guard: SqlPredicate; mutation: SqlMutation } | null>;
    prepareCopy?(ctx:RequestContext,fileId:string,source:Ref,target:Ref,fieldId:string):Promise<PreparedAttachmentCopy>;
};

export async function prepareStagedRecordAttachments(
  attachments: RecordAttachmentPort | undefined,
  ctx: RequestContext,
  descriptor: EntityDescriptor,
  values: Record<string, CellValue>,
  subject: Ref,
  prior?: ReadonlyMap<string, readonly SqlPredicate[]>,
) {
  const verified = new Map(prior);
  const mutations: SqlMutation[] = [];
  if (!attachments?.prepareStagedLink) return { verified, mutations };
  const staged = new Set<string>();
  for (const [fieldId, value] of Object.entries(values)) {
    if (descriptor.fields.get(fieldId)?.field.type !== 'attachment' || !Array.isArray(value)) continue;
    for (const member of value as AttachmentMember[]) {
      if (!('fileId' in member)) continue;
      const key = 'file:' + member.fileId;
      if (staged.has(key)) throw new AdmissionError('validation', 'A staged attachment can only be used once when creating a record.');
      if (verified.has(key)) continue;
      const link = await attachments.prepareStagedLink(ctx, member.fileId, subject, fieldId);
      if (link) {
        staged.add(key);
        verified.set(key, [link.guard]);
        mutations.push(link.mutation);
      }
    }
  }
  return { verified, mutations };
}
