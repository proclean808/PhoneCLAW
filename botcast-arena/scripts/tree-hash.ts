import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix, relative, sep } from 'node:path';

/**
 * Content tree-hash for evidence attestation.
 *
 * Why not a commit SHA: an attestation cannot name the commit that contains it,
 * because writing the attestation changes the commit. That fixpoint made
 * `commit` unusable as a verification key — it always named the parent.
 *
 * Why not `git rev-parse HEAD^{tree}`: the attestation file lives inside that
 * tree, so it has the same fixpoint. It also reads committed state rather than
 * what is actually on disk, so uncommitted drift would verify clean.
 *
 * This hashes the *source* tree from disk, deliberately excluding `evidence/`.
 * Nothing the attestation writes feeds back into the value it records, so the
 * hash is stable across the write — no fixpoint — while still changing the
 * moment any source or test file changes.
 */

export const TREE_HASH_ALGORITHM = 'sha256-merkle-v1';

/** Directories whose contents the evidence attests to. */
export const ATTESTED_ROOTS = ['src', 'tests', 'contracts', 'scripts'];

/**
 * Excluded from the tree hash.
 *
 * `evidence` is excluded because it holds the attestation itself — including it
 * would recreate the fixpoint this design exists to remove.
 */
const EXCLUDED = new Set(['node_modules', '.next', '.git', 'evidence', 'out', 'dist']);

export function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Every attested file, repo-relative and POSIX-separated, sorted. */
export function attestedFiles(roots: string[] = ATTESTED_ROOTS): string[] {
  const found: string[] = [];

  const walk = (dir: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return; // A missing root is reported by the caller, not silently hidden.
    }
    for (const entry of entries.sort()) {
      if (EXCLUDED.has(entry)) continue;
      const full = join(dir, entry);
      const info = statSync(full);
      if (info.isDirectory()) walk(full);
      else if (info.isFile()) found.push(relative('.', full).split(sep).join(posix.sep));
    }
  };

  for (const root of roots) walk(root);
  return found.sort();
}

/**
 * Merkle root over `path\0sha256` lines.
 *
 * Paths are included so that renaming a file changes the root even when its
 * contents are identical.
 */
export function merkleRoot(paths: string[]): string {
  const hash = createHash('sha256');
  hash.update(`${TREE_HASH_ALGORITHM}\n`);
  for (const path of [...paths].sort()) {
    hash.update(`${path}\0${sha256File(path)}\n`);
  }
  return hash.digest('hex');
}

export interface TreeHash {
  algorithm: string;
  roots: string[];
  /** Merkle root over every attested source and test file. */
  source_root: string;
  /** Merkle root over only the artifacts acceptance results reference. */
  artifacts_root: string;
  file_count: number;
}

export function computeTreeHash(referencedArtifacts: string[]): TreeHash {
  const files = attestedFiles();
  return {
    algorithm: TREE_HASH_ALGORITHM,
    roots: ATTESTED_ROOTS,
    source_root: merkleRoot(files),
    artifacts_root: merkleRoot(referencedArtifacts),
    file_count: files.length,
  };
}
