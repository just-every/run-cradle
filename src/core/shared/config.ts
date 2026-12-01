export type SeedConfig = {
  workspaceName: string
  landingMessage: string
  productName: string
  /** Optional installation-specific guidance shown on the sign-in page. */
  signInMessage?: string
  showPoweredByCredit: boolean
  /** Show the optional repair application in navigation; this grants no access. */
  enableRepairs?: boolean
}
