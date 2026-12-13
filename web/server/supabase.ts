import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import type { MatchRecord } from '../src/domain/matches.ts'

export interface SupabaseIdentity {
  id: string
  username: string
  rating: number
}

export class SupabaseIntegration {
  private readonly client: SupabaseClient | null

  constructor(
    url = process.env.SUPABASE_URL,
    secretKey = process.env.SUPABASE_SECRET_KEY,
  ) {
    this.client = url && secretKey
      ? createClient(url, secretKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : null
  }

  get configured(): boolean {
    return this.client !== null
  }

  async verifyAccessToken(accessToken: string | null): Promise<SupabaseIdentity | null> {
    if (!this.client || !accessToken) return null
    const { data, error } = await this.client.auth.getUser(accessToken)
    if (error || !data.user) return null
    const user = data.user
    const metadataUsername = user.user_metadata?.username
    let username = typeof metadataUsername === 'string' ? metadataUsername : ''
    const { data: profile } = await this.client
      .from('profiles')
      .select('username')
      .eq('id', user.id)
      .maybeSingle()
    if (profile?.username) username = profile.username
    const { data: ranking } = await this.client
      .from('rankings')
      .select('rating')
      .eq('player_id', user.id)
      .maybeSingle()
    return {
      id: user.id,
      username: username || `Duelist_${user.id.replaceAll('-', '').slice(0, 8)}`,
      rating: typeof ranking?.rating === 'number' ? ranking.rating : 1000,
    }
  }

  async recordVerifiedMatch(playerId: string, match: MatchRecord): Promise<void> {
    if (!this.client) return
    const { error } = await this.client.rpc('submit_verified_online_match', {
      p_match_id: match.id,
      p_player_id: playerId,
      p_opponent_id: null,
      p_opponent_name: match.opponent,
      p_outcome: match.outcome,
      p_turns: match.turns,
      p_completed_at: new Date(match.completedAt).toISOString(),
    })
    if (error) throw error
  }
}
