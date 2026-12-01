export type InstalledBrand = {
  name: string
  /** Public action colour, in #rrggbb format. */
  accent: string
  description: string
}

export type SeedConfig = {
  workspaceName: string
  landingMessage: string
  productName: string
  installedBrand?: InstalledBrand
  showPoweredByCredit: boolean
  /** Show the optional repair application in navigation; this grants no access. */
  enableRepairs?: boolean
}
