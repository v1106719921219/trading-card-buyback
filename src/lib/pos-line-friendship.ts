// This LINE Login channel is linked to the store's messaging account in
// LINE Developers. A user ID alone is not proof of friendship.
export type Friendship = 'friend' | 'missing' | 'unavailable'

export async function storeFriendship(channel: string, userId: string, accessToken?: string): Promise<Friendship> {
  if (!accessToken || !userId || !channel || accessToken.length > 4096) return 'unavailable'
  try {
    const signal = AbortSignal.timeout(6500)
    const options = { cache: 'no-store', redirect: 'error', signal } as const
    const authorized = { ...options, headers: { Authorization: 'Bearer ' + accessToken } }
    // Bind the token to both the configured Login channel and the verified ID
    // token's subject. Never accept a client-supplied flag or profile alone.
    const [token, profile, status] = await Promise.all([
      fetch('https://api.line.me/oauth2/v2.1/verify?' + new URLSearchParams({ access_token: accessToken }), options),
      fetch('https://api.line.me/v2/profile', authorized),
      fetch('https://api.line.me/friendship/v1/status', authorized),
    ])
    if (!token.ok || !profile.ok || !status.ok) return 'unavailable'
    const [meta, owner, relation] = await Promise.all([token.json(), profile.json(), status.json()])
    if (meta.client_id !== channel || !(meta.expires_in > 0) || owner.userId !== userId) return 'unavailable'
    if (relation.friendFlag === true) return 'friend'
    return relation.friendFlag === false ? 'missing' : 'unavailable'
  } catch {
    // Do not log token-bearing requests.
    return 'unavailable'
  }
}
