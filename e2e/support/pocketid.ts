// A stand-in for PocketID, which signs in anyone the tests ask for. It's a
// separate program, so Glint itself has no way to skip sign-in.
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { createServer, type Server } from 'node:http';

import { admin, pocketIDPort, pocketIDURL } from './settings.ts';

export const client = { id: 'glint-e2e', secret: 'only-for-tests', apiKey: 'only-for-tests' };

interface Attempt {
  email: string;
  name: string;
  nonce: string;
  challenge: string;
}

export function startPocketID(): Promise<Server> {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const attempts = new Map<string, Attempt>();
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = (claims: object) => {
    const body = `${encode({ alg: 'RS256', kid: 'e2e', typ: 'JWT' })}.${encode(claims)}`;
    return `${body}.${sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`;
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', pocketIDURL);
    const json = (value: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
    };
    switch (url.pathname) {
      case '/.well-known/openid-configuration':
        return json({
          issuer: pocketIDURL,
          authorization_endpoint: `${pocketIDURL}/authorize`,
          token_endpoint: `${pocketIDURL}/token`,
          jwks_uri: `${pocketIDURL}/keys`,
          id_token_signing_alg_values_supported: ['RS256'],
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
        });
      case '/api/admin/users': {
        // Everyone has an account already, so Glint never needs to make one. Their email is their ID.
        const email = url.searchParams.get('search');
        if (req.method !== 'GET' || req.headers['x-api-key'] !== client.apiKey || !email) {
          return json({ error: 'not supported' }, 400);
        }
        return json({ data: [{ id: email, email }] });
      }
      case '/keys':
        return json({ keys: [{ ...publicKey.export({ format: 'jwk' }), kid: 'e2e', alg: 'RS256', use: 'sig' }] });
      case '/authorize': {
        const query = url.searchParams;
        const email = query.get('email');
        if (!email) {
          // A person picks who to be. Tests can also add the email themselves.
          query.set('email', admin.email);
          query.set('name', admin.name);
          const link = `/authorize?${query}`.replaceAll('&', '&amp;');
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
            iss: pocketIDURL,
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
    server.listen(pocketIDPort, 'localhost', () => resolve(server));
  });
}
