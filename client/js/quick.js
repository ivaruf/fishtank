// Press Multiplayer and be in the same tank as everybody else.
//
// No code and no choice of host or join: there are three open tanks with names
// nobody ever sees, and every device walks them in the same order. It tries to
// CLAIM each one, and the broker answers the only question that matters: an id
// has one holder, so either the tank was empty and this device now hosts it, or
// somebody is there and this device joins them. Claiming first, rather than
// looking first, is what stops two people who press at the same moment from
// both becoming hosts and waiting for each other.
//
// The names are not three pictures, so the dialpad cannot reach these tanks
// and a private game cannot land in one (tests/codes.test.js).
//
// shortcut: the walk stops at the first empty tank, so someone can open tank
// one while people swim in tank two; worth a second look once tanks fill up.
export const QUICK_ROOMS = ["quick-1", "quick-2", "quick-3"];

const reason = (error) => error?.i18n?.[0];

// host(room) and join(room) resolve once this device is in, or throw an error
// carrying an i18n key; cancelled() says the player has walked away. Resolves
// with whatever they resolved with, or null when every tank was full or
// silent, or nobody is waiting any more.
export async function findRoom({ host, join, cancelled }) {
  for (const room of QUICK_ROOMS) {
    if (cancelled()) return null;
    try {
      return await host(room);
    } catch (error) {
      // Only "somebody has it" means there is somebody to join. Anything else
      // is the broker being out of reach, and the next tank is no nearer.
      if (reason(error) !== "net.taken") throw error;
    }
    if (cancelled()) return null;
    try {
      return await join(room);
    } catch (error) {
      // Walking on would leave two friends in two tanks with no idea why.
      if (reason(error) === "conn.mismatch") throw error;
    }
  }
  return null;
}
