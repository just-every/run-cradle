import branding from '../../branding.json' with { type: 'json' }

export function notificationSubject(bodies: string[]) {
  return bodies.length === 1 ? bodies[0]!.split('\n')[0]! : `Your ${branding.name} notifications`
}

export function matchesNotificationSubject(subject: string, bodies: string[]) {
  // Older queued batches carry the subject authorized before branding was configurable.
  return subject === notificationSubject(bodies) || (bodies.length > 1 && subject === 'Your Cradle notifications')
}
