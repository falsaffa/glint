import { Code, ConnectError } from '@connectrpc/connect';

/** A message for the user. Glint's server writes its own; other failures get a general one. */
export function errorMessage(error: unknown): string {
  const { code, rawMessage } = ConnectError.from(error);
  if (code === Code.Unknown || code === Code.Unavailable) {
    return "Can't reach the Glint server. Check that it's running, then try again.";
  }
  return rawMessage;
}
