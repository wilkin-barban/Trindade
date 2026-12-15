/**
 * The Trindade account an ERP seat's operator needs before the seat can be imported.
 *
 * The login is the name with everything that is not a letter or a digit removed. Passwords are no longer
 * derived from the login: the server generates a random temporary credential and forces a change.
 */

/** The login for a seat operator: letters and digits only, accents folded, lower case. */
export function deriveOperatorUsername(seatName: string): string {
  return String(seatName ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** The seat shouts `JOAO H`; the person is `Joao H`, and that is what every screen will show. */
export function operatorDisplayName(seatName: string): string {
  return String(seatName ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase()
    .replace(/(^|\s)(\p{L})/gu, (_match, space: string, letter: string) => space + letter.toUpperCase());
}
