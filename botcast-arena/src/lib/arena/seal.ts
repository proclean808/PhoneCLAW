import { createCipheriv, createDecipheriv, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { ArenaError } from '@/lib/contracts';

const MODULE_ID = 'M07_DEBATE_JUDGING';

/**
 * Sealed-answer custody.
 *
 * The earlier design put the plaintext in the SEALED_ANSWER_SUBMITTED payload
 * and relied on the read path redacting it. That made the sealing guarantee a
 * property of every reader, forever — and one reader that forgot (the
 * idempotency fingerprint, DEFECT-002) broke it. It also meant the plaintext
 * sat in database rows before reveal, so anyone with a psql prompt could read
 * a sealed answer.
 *
 * Sealing is now structural: the ledger stores an AES-256-GCM envelope plus a
 * SHA-256 commitment, never the plaintext. Nothing before the reveal event can
 * leak an answer, because nothing before the reveal event contains one.
 *
 * At reveal, the engine decrypts and writes the plaintext into the
 * SEALED_ANSWERS_REVEALED event, so replay after a reveal reproduces the
 * answers from the log alone with no key. Replay before a reveal reproduces
 * exactly what history held at that point: commitments only.
 *
 * The commitment lets a reviewer verify after reveal that the text was not
 * swapped between sealing and revealing.
 */

export const SEAL_ALGORITHM = 'aes-256-gcm';

export interface SealedEnvelope {
  alg: typeof SEAL_ALGORITHM;
  /** base64 initialisation vector */
  iv: string;
  /** base64 ciphertext */
  ct: string;
  /** base64 GCM auth tag */
  tag: string;
}

/**
 * Resolve the sealing key.
 *
 * Fails closed: without a key the Arena refuses to accept a sealed answer
 * rather than storing one in the clear. A sealed round that silently stopped
 * sealing would be worse than one that refused to start.
 */
function sealKey(): Buffer {
  const raw = process.env.BOTCAST_SEAL_KEY?.trim();
  if (!raw) {
    throw new ArenaError(
      'SEAL_UNAVAILABLE',
      'BOTCAST_SEAL_KEY is not set; refusing to accept a sealed answer that could only be stored in plaintext',
      MODULE_ID,
      { required_env: 'BOTCAST_SEAL_KEY' },
    );
  }
  const key = /^[0-9a-fA-F]{64}$/.test(raw)
    ? Buffer.from(raw, 'hex')
    : Buffer.from(raw, 'base64');
  if (key.length !== 32) {
    throw new ArenaError(
      'SEAL_UNAVAILABLE',
      `BOTCAST_SEAL_KEY must decode to 32 bytes (got ${key.length}); use 64 hex chars or 32 base64-encoded bytes`,
      MODULE_ID,
    );
  }
  return key;
}

export function sealAvailable(): boolean {
  try {
    sealKey();
    return true;
  } catch {
    return false;
  }
}

/** SHA-256 commitment, safe to publish while the answer is still sealed. */
export function commitmentOf(plaintext: string): string {
  return createHash('sha256').update(plaintext, 'utf8').digest('hex');
}

export function seal(plaintext: string): { envelope: SealedEnvelope; commitment: string } {
  const key = sealKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv(SEAL_ALGORITHM, key, iv);
  const ct = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    envelope: {
      alg: SEAL_ALGORITHM,
      iv: iv.toString('base64'),
      ct: ct.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
    },
    commitment: commitmentOf(plaintext),
  };
}

/**
 * Open an envelope and verify it against its commitment.
 *
 * A commitment mismatch means the stored answer is not the one that was
 * committed to, which is a tampering signal — so it raises rather than
 * returning text the reviewer would have no reason to distrust.
 */
export function unseal(envelope: SealedEnvelope, commitment: string): string {
  const key = sealKey();
  if (envelope.alg !== SEAL_ALGORITHM) {
    throw new ArenaError(
      'SEAL_UNAVAILABLE',
      `unsupported seal algorithm ${envelope.alg}`,
      MODULE_ID,
    );
  }
  let plaintext: string;
  try {
    const decipher = createDecipheriv(SEAL_ALGORITHM, key, Buffer.from(envelope.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(envelope.tag, 'base64'));
    plaintext = Buffer.concat([
      decipher.update(Buffer.from(envelope.ct, 'base64')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    // Deliberately not echoing the cipher error: it can carry fragments of the
    // material we are trying to keep sealed.
    throw new ArenaError(
      'SEAL_UNAVAILABLE',
      'sealed answer failed authenticated decryption (wrong key or tampered envelope)',
      MODULE_ID,
    );
  }

  const actual = Buffer.from(commitmentOf(plaintext), 'hex');
  const expected = Buffer.from(commitment, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    throw new ArenaError(
      'SEAL_COMMITMENT_MISMATCH',
      'revealed answer does not match its recorded commitment',
      MODULE_ID,
    );
  }
  return plaintext;
}
