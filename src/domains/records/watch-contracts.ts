export type WatchTarget = { kind: 'record' | 'view' | 'table'; id: string }
export type WatchFrequency = 'immediate' | 'daily'
export type WatchSettings = { frequency: WatchFrequency | null }
