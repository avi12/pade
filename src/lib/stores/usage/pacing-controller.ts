// The badge's door into the live pacing loop: the loop registers its overrides
// here, and the badge actions, the terminal and the handoff flow call ease,
// skip, resume and take-over without importing the loop itself.

/** The overrides a badge offers, wired to the live pacing loop. */
interface PacingController {
  ease: (id: string) => Promise<void>;
  skip: (id: string) => Promise<void>;
  resume: (id: string) => Promise<void>;
  takeOver: (id: string) => Promise<void>;
  lock: (id: string) => Promise<void>;
}

let controller: PacingController | null = null;

/** The live pacing loop wires its overrides here on start, and clears them on
 *  dispose, so the badge actions below reach whichever loop is running. */
export function setPacingController(next: PacingController | null) {
  controller = next;
}

/** Undo pacing's latest step on a session. */
export async function easePacing(id: string) {
  await controller?.ease(id);
}

/** Leave a session alone for the rest of its window, undoing every step. */
export async function skipPacing(id: string) {
  await controller?.skip(id);
}

/** Continue a stopped or resting session now. */
export async function resumePacing(id: string) {
  await controller?.resume(id);
}

/** The user locked a session's model and effort: pacing lets go of it at once,
 *  keeping the model and effort it runs now, and leaves it alone from then on. */
export async function lockPacing(id: string) {
  await controller?.lock(id);
}

/** A prompt was submitted in a session - by the user, or by a PADE flow such
 *  as a handoff: whatever pacing holds on it gives way to that turn, which
 *  keeps its slower model and effort. */
export async function takeOverPacing(id: string) {
  await controller?.takeOver(id);
}
