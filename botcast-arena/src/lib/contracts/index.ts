/**
 * M01_CANONICAL_CONTRACTS — public surface.
 *
 * Downstream modules import from here and nowhere deeper. That is what makes
 * the M01 acceptance gate ("no module imports another module's internal
 * implementation") checkable rather than aspirational.
 */
export * from './primitives';
export * from './persona';
export * from './episode';
export * from './events';
export * from './evidence';
export * from './tools';
export * from './channels';
export * from './judging';
export * from './modules';
