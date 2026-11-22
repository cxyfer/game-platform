import { decodeIdToken, Discord, generateCodeVerifier, generateState, Google } from 'arctic';
import type { Config } from './config';

export type Provider = 'google' | 'discord';

/** provider 回傳的資料只取穩定 user id 與顯示名稱（P-ID-03） */
export interface OAuthIdentity {
  subject: string;
  displayName: string | null;
}

export interface OAuthProvider {
  authorizationURL(state: string, codeVerifier: string): URL;
  complete(code: string, codeVerifier: string): Promise<OAuthIdentity>;
}

export type OAuthProviders = Partial<Record<Provider, OAuthProvider>>;

export { generateCodeVerifier, generateState };

export function createOAuthProviders(config: Config): OAuthProviders {
  const e = config.env;
  const callback = (p: Provider) => `${e.PUBLIC_ORIGIN}/api/auth/oauth/${p}/callback`;
  const out: OAuthProviders = {};
  if (e.OAUTH_GOOGLE_CLIENT_ID && e.OAUTH_GOOGLE_CLIENT_SECRET) {
    const google = new Google(e.OAUTH_GOOGLE_CLIENT_ID, e.OAUTH_GOOGLE_CLIENT_SECRET, callback('google'));
    out.google = {
      authorizationURL: (state, verifier) => google.createAuthorizationURL(state, verifier, ['openid', 'profile']),
      async complete(code, verifier) {
        const tokens = await google.validateAuthorizationCode(code, verifier);
        const claims = decodeIdToken(tokens.idToken()) as { sub?: string; name?: string };
        if (!claims.sub) throw new Error('google id token without sub');
        return { subject: claims.sub, displayName: claims.name ?? null };
      },
    };
  }
  if (e.OAUTH_DISCORD_CLIENT_ID && e.OAUTH_DISCORD_CLIENT_SECRET) {
    const discord = new Discord(e.OAUTH_DISCORD_CLIENT_ID, e.OAUTH_DISCORD_CLIENT_SECRET, callback('discord'));
    out.discord = {
      authorizationURL: (state, verifier) => discord.createAuthorizationURL(state, verifier, ['identify']),
      async complete(code, verifier) {
        const tokens = await discord.validateAuthorizationCode(code, verifier);
        const res = await fetch('https://discord.com/api/users/@me', { headers: { Authorization: `Bearer ${tokens.accessToken()}` } });
        if (!res.ok) throw new Error(`discord /users/@me ${res.status}`);
        const me = (await res.json()) as { id?: string; global_name?: string | null; username?: string };
        if (!me.id) throw new Error('discord user without id');
        return { subject: me.id, displayName: me.global_name ?? me.username ?? null };
      },
    };
  }
  return out;
}
