// Rer dev serves browser modules beneath src/, so keep the shared limit here.
// The file-upload journey checks the boundary declared in seed.json.
export const directUploadBytes = 100 * 1024 * 1024
export const directUploadLimit = `100 MB (${directUploadBytes} bytes)`
