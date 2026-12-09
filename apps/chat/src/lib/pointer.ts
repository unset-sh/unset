/** Whether the main pointer is a finger: focusing a field there raises the on-screen keyboard. */
export const coarsePointer = (): boolean => window.matchMedia("(pointer: coarse)").matches;
