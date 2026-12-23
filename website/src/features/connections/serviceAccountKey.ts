/** The longest key Glint reads, as on the server. Google's are about 2,400 characters. */
export const maxKeyLength = 20_000;

export type ServiceAccountKey = { ok: true; email: string; project: string } | { ok: false; problem: string };

/**
 * Checks a service account's key file, so that a wrong file is caught before
 * it's sent. The server checks it again, along with the private key inside.
 */
export function readServiceAccountKey(text: string): ServiceAccountKey {
  const refuse = (problem: string): ServiceAccountKey => ({ ok: false, problem });
  if (text.trim() === '') {
    return refuse("Add the service account's key");
  }
  if (text.length > maxKeyLength) {
    return refuse('This is too long to be a service account key.');
  }
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    file = null;
  }
  if (typeof file !== 'object' || file === null || Array.isArray(file)) {
    return refuse("This isn't a service account key. It should be the whole JSON file that Google gave you.");
  }
  const { type, project_id: project, client_email: email, private_key: privateKey } = file as Record<string, unknown>;
  if (type !== 'service_account') {
    return refuse(
      'This is a different kind of Google credential. Glint needs a service account\'s key, whose file says "type": "service_account".',
    );
  }
  if (typeof project !== 'string' || typeof email !== 'string' || !project || !email || !privateKey) {
    return refuse('This key is missing its project, email, or private key. Use the whole file, as Google gave it to you.');
  }
  return { ok: true, email, project };
}
