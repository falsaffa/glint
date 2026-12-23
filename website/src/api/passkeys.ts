// Makes and uses passkeys with the browser's own navigator.credentials. Glint
// sends its options as JSON, with binary fields in base64url, and expects the
// answer the same way. These endpoints work without a session.

/** Why a passkey didn't work. The page explains it with passkeyMessage. */
export class PasskeyError extends Error {
  constructor(readonly reason: string) {
    super(`passkey: ${reason}`);
  }
}

const messages: Record<string, string> = {
  cancelled: "The passkey wasn't used. Try again when you're ready.",
  exists: 'This device already has a passkey for you in Glint. Use it to sign in, or add one on another device.',
  unsupported: "This browser can't use passkeys. Try another browser, or sign in another way.",
  unknown_passkey:
    "Glint doesn't know that passkey. It may have been removed. Sign in another way, or ask an admin for a sign-in link.",
  deactivated: 'Your Glint account is deactivated. Ask an admin to reactivate it.',
  signed_out: "You're signed out. Sign in again, then add the passkey.",
  link_invalid: "This link doesn't work. It may have been replaced by a newer one.",
  link_expired: 'This link has expired.',
  link_used: 'This link was used already. It works only once.',
  set_up: 'Glint is set up already. Sign in instead.',
  unavailable: "Glint can't use passkeys at its address. Ask whoever runs Glint to give it an HTTPS address.",
};

export function passkeyMessage(failure: unknown): string {
  const reason = failure instanceof PasskeyError ? failure.reason : 'failed';
  return messages[reason] ?? 'Something went wrong with the passkey. Try again.';
}

function decode(value: string): ArrayBuffer {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '='));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function encode(value: ArrayBuffer | null): string | undefined {
  if (value === null) {
    return undefined;
  }
  let binary = '';
  for (const byte of new Uint8Array(value)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

interface Descriptor {
  id: string;
  type: PublicKeyCredentialType;
  transports?: AuthenticatorTransport[];
}

interface CreationOptionsJSON {
  publicKey: Omit<PublicKeyCredentialCreationOptions, 'challenge' | 'user' | 'excludeCredentials'> & {
    challenge: string;
    user: { id: string; name: string; displayName: string };
    excludeCredentials?: Descriptor[];
  };
}

interface RequestOptionsJSON {
  publicKey: Omit<PublicKeyCredentialRequestOptions, 'challenge' | 'allowCredentials'> & {
    challenge: string;
    allowCredentials?: Descriptor[];
  };
}

const toDescriptor = (d: Descriptor): PublicKeyCredentialDescriptor => ({ ...d, id: decode(d.id) });

async function post(path: string, body?: unknown): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new PasskeyError('failed');
  }
  const reply = (await response.json().catch(() => ({}))) as { error?: string };
  if (!response.ok) {
    throw new PasskeyError(reply.error ?? 'failed');
  }
  return reply;
}

/** Turns the browser refusing into a reason. */
function refused(failure: unknown): PasskeyError {
  if (failure instanceof DOMException) {
    if (failure.name === 'NotAllowedError' || failure.name === 'AbortError') {
      return new PasskeyError('cancelled');
    }
    if (failure.name === 'InvalidStateError') {
      return new PasskeyError('exists');
    }
    if (failure.name === 'NotSupportedError') {
      return new PasskeyError('unsupported');
    }
  }
  return new PasskeyError('failed');
}

function supported() {
  return typeof window.PublicKeyCredential === 'function' && navigator.credentials !== undefined;
}

/** Signs in with whichever passkey for Glint the person picks. */
export async function signInWithPasskey(): Promise<void> {
  if (!supported()) {
    throw new PasskeyError('unsupported');
  }
  const options = (await post('/auth/passkey/sign-in/start')) as RequestOptionsJSON;
  let credential: PublicKeyCredential;
  try {
    credential = (await navigator.credentials.get({
      publicKey: {
        ...options.publicKey,
        challenge: decode(options.publicKey.challenge),
        allowCredentials: options.publicKey.allowCredentials?.map(toDescriptor),
      },
    })) as PublicKeyCredential;
  } catch (failure) {
    throw refused(failure);
  }
  const response = credential.response as AuthenticatorAssertionResponse;
  await post('/auth/passkey/sign-in/finish', {
    id: credential.id,
    rawId: encode(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    clientExtensionResults: credential.getClientExtensionResults(),
    response: {
      clientDataJSON: encode(response.clientDataJSON),
      authenticatorData: encode(response.authenticatorData),
      signature: encode(response.signature),
      userHandle: encode(response.userHandle),
    },
  });
}

/** What a new passkey is for. */
export type PasskeyPurpose =
  /** The first Admin, with a setup link. */
  | { purpose: 'setup'; token: string; name: string; email: string }
  /** Someone with a sign-in link. */
  | { purpose: 'link'; token: string }
  /** Someone joining with an invitation's link. */
  | { purpose: 'invite'; token: string }
  /** Whoever is signed in. */
  | { purpose: 'add' };

/** Makes a passkey. For setup, link, and invite, it also signs them in. */
export async function createPasskey(what: PasskeyPurpose): Promise<void> {
  if (!supported()) {
    throw new PasskeyError('unsupported');
  }
  const options = (await post('/auth/passkey/register/start', what)) as CreationOptionsJSON;
  let credential: PublicKeyCredential;
  try {
    credential = (await navigator.credentials.create({
      publicKey: {
        ...options.publicKey,
        challenge: decode(options.publicKey.challenge),
        user: { ...options.publicKey.user, id: decode(options.publicKey.user.id) },
        excludeCredentials: options.publicKey.excludeCredentials?.map(toDescriptor),
      },
    })) as PublicKeyCredential;
  } catch (failure) {
    throw refused(failure);
  }
  const response = credential.response as AuthenticatorAttestationResponse;
  await post(`/auth/passkey/register/finish?purpose=${what.purpose}`, {
    id: credential.id,
    rawId: encode(credential.rawId),
    type: credential.type,
    authenticatorAttachment: credential.authenticatorAttachment ?? undefined,
    clientExtensionResults: credential.getClientExtensionResults(),
    response: {
      clientDataJSON: encode(response.clientDataJSON),
      attestationObject: encode(response.attestationObject),
      transports: response.getTransports?.() ?? [],
    },
  });
}

export interface LinkInfo {
  purpose: 'setup' | 'sign_in';
  /** Who a sign-in link is for. */
  name: string;
  email: string;
}

async function describe<T>(path: string): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path);
  } catch {
    throw new PasskeyError('failed');
  }
  const reply = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) {
    throw new PasskeyError(reply.error ?? 'failed');
  }
  return reply;
}

/** Checks a setup or sign-in link. It throws a PasskeyError if it doesn't work. */
export function describeLink(token: string): Promise<LinkInfo> {
  return describe(`/auth/links/${encodeURIComponent(token)}`);
}

export interface InvitationInfo {
  name: string;
  email: string;
  role: 'admin' | 'editor' | 'viewer';
  /** The admin's name, or empty if they've gone. */
  invitedBy: string;
}

/** Checks an invitation's link. It throws a PasskeyError if it doesn't work. */
export function describeInvitation(token: string): Promise<InvitationInfo> {
  if (token === '') {
    return Promise.reject(new PasskeyError('link_invalid'));
  }
  return describe(`/auth/invitations/${encodeURIComponent(token)}`);
}
