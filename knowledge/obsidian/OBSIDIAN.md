# Obsidian — knowledge contract (vault path is discovered, never guessed)

## Markers

A directory is an Obsidian vault only if it contains a `.obsidian/` directory.
`.obsidian/app.json` raises confidence to `high`.

## Candidate roots (probed in order, all recorded)

```
$OBSIDIAN_VAULT, $PLATFORMULA_OBSIDIAN_VAULT       (explicit, wins if valid)
/storage/emulated/0/{Obsidian,Documents/Obsidian,Documents}
/sdcard/{Obsidian,Documents/Obsidian}
~/storage/shared/{Obsidian,Documents/Obsidian}      (Termux storage bridge)
~/Obsidian, ~/Documents/Obsidian, ~/vaults
$PLATFORMULA_HOME/knowledge
```

## Controlled test (only when a vault is found)

1. write `_platformula/_pla-probe-<ts>-<rand>.md` with a known body
2. read it back, compare sha256 to the written body's sha256
3. re-read after `fsync`+reopen, compare again (catches sync-layer rewrites)
4. record both hashes and the byte counts in `evidence/obsidian-discovery.json`
5. remove the probe note unless `--keep-probe` is passed

The probe never writes outside `_platformula/` and never modifies an existing
note.

## Blocked state

If no candidate carries the marker:

```
status: BLOCKED_OBSIDIAN_VAULT_NOT_FOUND
```

with the full probed-path list as evidence. Success is never reported without
both hashes matching.
