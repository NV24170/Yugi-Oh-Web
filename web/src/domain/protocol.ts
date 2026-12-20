/** WebSocket subprotocol shared by the browser client and the multiplayer server. */
export const MULTIPLAYER_PROTOCOL = 'aegis.v1'

/** Prefix of the subprotocol that carries a Supabase access token during the handshake. */
export const ACCESS_TOKEN_PROTOCOL_PREFIX = 'supabase.'

/**
 * Subprotocols a browser offers when connecting. The access token travels in the
 * Sec-WebSocket-Protocol header instead of the URL, so it does not appear in access logs.
 */
export function multiplayerProtocols(accessToken: string | null | undefined): string[] {
  return accessToken
    ? [MULTIPLAYER_PROTOCOL, `${ACCESS_TOKEN_PROTOCOL_PREFIX}${accessToken}`]
    : [MULTIPLAYER_PROTOCOL]
}
