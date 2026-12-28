import { MongoReadFrom, MongoTls } from '../../gen/glint/v1/connection_pb';

/** What a connection string sets. Only what it names is set, so the rest of the form stays as it is. */
export interface MongoSettings {
  address: string;
  username?: string;
  password?: string;
  database?: string;
  authDatabase?: string;
  replicaSet?: string;
  tls?: MongoTls;
  readFrom?: MongoReadFrom;
}

export type ReadConnectionString = { ok: true; settings: MongoSettings } | { ok: false; problem: string };

const srvScheme = 'mongodb+srv://';
const scheme = 'mongodb://';

/** Options that say how to write, which a reader doesn't need. */
const ignored = new Set(['retrywrites', 'retryreads', 'w', 'wtimeoutms', 'journal', 'appname']);

/** Options that would make Glint read a file on its own machine. */
const files = new Set([
  'tlscafile',
  'tlscertificatekeyfile',
  'tlscertificatekeyfilepassword',
  'tlscrlfile',
  'sslcafile',
  'sslpemkeyfile',
  'sslpemkeypassword',
  'sslcrlfile',
]);

/** Options that skip checking the server, which is what Require means. */
const unchecked = new Set([
  'tlsinsecure',
  'tlsallowinvalidcertificates',
  'tlsallowinvalidhostnames',
  'tlsdisableocspendpointcheck',
  'tlsdisablecertificaterevocationcheck',
  'sslallowinvalidcertificates',
  'sslallowinvalidhostnames',
]);

/** Sign-in with a password. The driver chooses between the two. */
const passwordMechanisms = new Set(['scram-sha-1', 'scram-sha-256']);

const readFrom: Record<string, MongoReadFrom> = {
  secondarypreferred: MongoReadFrom.SECONDARY_PREFERRED,
  primary: MongoReadFrom.PRIMARY,
};

function decode(part: string): string | null {
  try {
    return decodeURIComponent(part);
  } catch {
    return null;
  }
}

/**
 * Reads a pasted MongoDB connection string into the form's fields, in the
 * browser. It accepts only the options that Glint has a field for, ignores
 * those about writing, and refuses the rest by name, so nothing in a string
 * changes how Glint connects without being seen.
 */
export function readConnectionString(text: string): ReadConnectionString {
  const trimmed = text.trim();
  const lower = trimmed.toLowerCase();
  const srv = lower.startsWith(srvScheme);
  if (!srv && !lower.startsWith(scheme)) {
    return { ok: false, problem: 'A connection string starts with mongodb:// or mongodb+srv://.' };
  }
  const rest = trimmed.slice(srv ? srvScheme.length : scheme.length);
  const end = rest.search(/[/?]/);
  const authority = end === -1 ? rest : rest.slice(0, end);
  const after = end === -1 ? '' : rest.slice(end);
  const at = authority.lastIndexOf('@');
  const hosts = authority.slice(at + 1);
  if (hosts === '') {
    return { ok: false, problem: 'This connection string has no host.' };
  }
  const settings: MongoSettings = { address: srv ? srvScheme + hosts : hosts };

  if (at !== -1) {
    const userInfo = authority.slice(0, at);
    const colon = userInfo.indexOf(':');
    const username = decode(colon === -1 ? userInfo : userInfo.slice(0, colon));
    const password = colon === -1 ? '' : decode(userInfo.slice(colon + 1));
    if (username === null || password === null) {
      return { ok: false, problem: 'The username or password in this connection string isn’t written correctly.' };
    }
    settings.username = username;
    // Atlas shows <password> where it goes, for the admin to fill in.
    if (password !== '' && password !== '<password>' && password !== '<db_password>') {
      settings.password = password;
    }
  }

  const question = after.indexOf('?');
  const path = question === -1 ? after : after.slice(0, question);
  const database = decode(path.replace(/^\//, ''));
  if (database === null) {
    return { ok: false, problem: 'The database in this connection string isn’t written correctly.' };
  }
  if (database !== '') {
    settings.database = database;
  }

  for (const [name, value] of new URLSearchParams(question === -1 ? '' : after.slice(question + 1))) {
    const option = name.toLowerCase();
    const lowerValue = value.toLowerCase();
    if (ignored.has(option)) {
      continue;
    }
    if (files.has(option)) {
      return { ok: false, problem: `Glint can’t use ${name}, because it names a file on Glint’s own server.` };
    }
    if (unchecked.has(option)) {
      return {
        ok: false,
        problem: `Glint can’t use ${name}. To connect without checking the server’s certificate, remove it, and choose Require for TLS.`,
      };
    }
    switch (option) {
      case 'replicaset':
        settings.replicaSet = value;
        break;
      case 'authsource':
        settings.authDatabase = value;
        break;
      case 'tls':
      case 'ssl':
        if (lowerValue !== 'true' && lowerValue !== 'false') {
          return { ok: false, problem: `${name} is true or false, not “${value}”.` };
        }
        settings.tls = lowerValue === 'true' ? MongoTls.VERIFY : MongoTls.OFF;
        break;
      case 'readpreference': {
        const chosen = readFrom[lowerValue];
        if (chosen === undefined) {
          return {
            ok: false,
            problem: `Glint reads from a secondary when there is one, or from the primary, not “${value}”. Remove readPreference, and choose below.`,
          };
        }
        settings.readFrom = chosen;
        break;
      }
      case 'authmechanism':
        if (!passwordMechanisms.has(lowerValue)) {
          return {
            ok: false,
            problem: `Glint signs in to MongoDB only with a username and password, not with ${value}.`,
          };
        }
        break;
      default:
        return { ok: false, problem: `Glint doesn’t use the option ${name}. Remove it from the connection string.` };
    }
  }
  return { ok: true, settings };
}
