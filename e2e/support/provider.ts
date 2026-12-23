// A stand-in for an identity provider, such as PocketID, which signs in anyone
// the tests ask for. Under /second it's another one. It's a separate program, so Glint itself has no way to skip
// sign-in.
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';

import { admin, providerPort, providerURL } from './settings.ts';

export const client = { id: 'glint-e2e', secret: 'only-for-tests' };

interface Attempt {
  email: string;
  name: string;
  nonce: string;
  challenge: string;
}

export function startProvider(): Promise<Server> {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const attempts = new Map<string, Attempt>();
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = (claims: object) => {
    const body = `${encode({ alg: 'RS256', kid: 'e2e', typ: 'JWT' })}.${encode(claims)}`;
    return `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`;
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', providerURL);
    const json = (value: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    };
    // Under /second, it's another provider, for tests that add and remove one.
    const second = url.pathname.startsWith('/second/');
    const issuer = second ? `${providerURL}/second` : providerURL;
    switch (second ? url.pathname.slice('/second'.length) : url.pathname) {
      case '/.well-known/openid-configuration':
        return json({
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/keys`,
          id_token_signing_alg_values_supported: ['RS256'],
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
        });
      case '/keys':
        return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'e2e', alg: 'RS256', use: 'sig' }] });
      case '/authorize': {
        const query = url.searchParams;
        const email = query.get('email');
        if (!email) {
          // A person picks who to be. Tests can also add the email themselves.
          query.set('email', admin.email);
          query.set('name', admin.name);
          const link = `${second ? '/second' : ''}/authorize?${query}`.replaceAll('&', '&amp;');
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(`<!doctype html><link rel="icon" href="data:,"><a href="${link}">Continue as ${admin.name}</a>`);
          return;
        }
        const code = randomUUID();
        attempts.set(code, {
          email,
          name: query.get('name') ?? email,
          nonce: query.get('nonce') ?? '',
          challenge: query.get('code_challenge') ?? '',
        });
        // Only ever goes back to Glint, as a registered client would.
        const back = new URL(query.get('redirect_uri') ?? '');
        back.search = new URLSearchParams({ code, state: query.get('state') ?? '' }).toString();
        res.writeHead(302, { Location: back.href }).end();
        return;
      }
      case '/token': {
        let body = '';
        for await (const chunk of req) {
          body += chunk;
        }
        const form = new URLSearchParams(body);
        const basic = Buffer.from((req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString();
        const attempt = attempts.get(form.get('code') ?? '');
        attempts.delete(form.get('code') ?? '');
        const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
        if (basic !== `${client.id}:${client.secret}` || !attempt || attempt.challenge !== challenge) {
          return json({ error: 'invalid_grant' }, 400);
        }
        return json({
          access_token: randomUUID(),
          token_type: 'Bearer',
          id_token: token({
            iss: issuer,
            aud: client.id,
            sub: attempt.email,
            exp: Math.floor(Date.now() / 1000) + 3600,
            iat: Math.floor(Date.now() / 1000),
            nonce: attempt.nonce,
            email: attempt.email,
            name: attempt.name,
          }),
        });
      }
      default:
        res.writeHead(404).end();
    }
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(providerPort, 'localhost', () => resolve(server));
  });
}
