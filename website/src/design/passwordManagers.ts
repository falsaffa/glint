/**
 * Tells 1Password to leave a field alone. Otherwise it offers someone's own
 * details for any field called Name, such as a new folder's. The theme gives
 * this to every text field.
 */
export const notForPasswordManagers = { 'data-1p-ignore': true };

/**
 * For the few text fields where a password manager helps: someone's own name
 * and email, and the username or ID that goes with a password or secret.
 * Null, since Mantine would put the theme's value in place of undefined.
 */
export const forPasswordManagers = { 'data-1p-ignore': null };
