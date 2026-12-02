import { z } from 'zod';
export const id=z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/);
export const instant=z.iso.datetime();
export const ref=z.object({appId:id,entityId:id,recordId:id}).strict();
export const link=z.object({sourceId:id,sourceVersion:z.number().int().positive(),locator:z.discriminatedUnion('kind',[z.object({kind:z.literal('text'),start:z.number().int().nonnegative(),end:z.number().int().positive()}).strict(),z.object({kind:z.literal('page'),page:z.number().int().positive(),region:z.array(z.number().finite()).length(4).optional()}).strict(),z.object({kind:z.literal('field'),path:z.string().min(1).max(512)}).strict()]),observedAt:instant}).strict();
export const captureInput=z.object({commandId:id,subject:ref,fieldIds:z.array(id).min(1).max(200),kind:z.enum(['text','email','file','form','connector','inspection']),content:z.string().max(1_000_000),fileIds:z.array(id).max(100).default([]),effectiveAt:instant.nullable(),connectionId:id.nullable().default(null),externalId:z.string().max(500).nullable().default(null),sourceReleaseId:id.nullable().default(null)}).strict();
