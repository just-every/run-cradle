import seed from '../../../seed.json' with {type:'json'}

export const directUploadBytes = seed.limits.attachmentUploadBytes
export const directUploadLimit = `${directUploadBytes / 1024 ** 2} MB (${directUploadBytes} bytes)`
