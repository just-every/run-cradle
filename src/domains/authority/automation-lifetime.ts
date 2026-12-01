// Credential and grant storage require a timestamp. Reserve the last
// ISO/SQLite instant for automation approvals without a configured expiry.
export const automationNoExpiry = '9999-12-31T23:59:59.999Z'
export const automationNoExpiryTime = Date.parse(automationNoExpiry)
