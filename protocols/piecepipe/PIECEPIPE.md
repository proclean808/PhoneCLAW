# PiecePipe — contract

A *pipe* is a directory holding a byte-exact, order-locked, hash-chained
decomposition of one payload.

```
<pipe>/
  manifest.json        # piecepipe.manifest/v1, validated by piecepipe.manifest.schema.json
  pieces/000000.piece  # fixed-size pieces, last one may be short
  pieces/000001.piece
```

## Chain rule

```
chain_hash[0] = SHA256( "0"*64 + ":" + sha256(piece[0]) )
chain_hash[i] = SHA256( chain_hash[i-1] + ":" + sha256(piece[i]) )
final_chain_hash = chain_hash[piece_count-1]   (genesis when piece_count == 0)
```

`prev_hash[i]` is `chain_hash[i-1]` (genesis for i == 0). Both `prev_hash` and
`chain_hash` are recorded per piece so a break localises to one index.

## Verification is fail-closed

`pla-piecepipe verify` exits non-zero and emits a typed failure for any of:

| code | condition |
|------|-----------|
| `MANIFEST_MISSING` / `MANIFEST_UNREADABLE` | no readable manifest.json |
| `MANIFEST_SCHEMA_INVALID` | manifest fails piecepipe.manifest/v1 |
| `PIECE_MISSING` | a manifest piece has no file on disk |
| `PIECE_SIZE_MISMATCH` | on-disk size differs from manifest |
| `PIECE_HASH_MISMATCH` | sha256 of piece bytes differs from manifest |
| `BAD_ORDERING` | indices not 0..n-1 strictly ascending, or path/index disagree |
| `PIECE_COUNT_MISMATCH` | `piece_count` differs from `len(pieces)` |
| `PREV_HASH_BROKEN` | `prev_hash[i] != chain_hash[i-1]` (or `!= genesis` at i == 0) |
| `CHAIN_HASH_BROKEN` | recomputed `chain_hash[i]` differs from manifest |
| `FINAL_CHAIN_MISMATCH` | recomputed final chain hash differs from manifest |
| `SOURCE_HASH_MISMATCH` | reassembled bytes differ from `source.sha256` |
| `EXTRA_PIECE_FILE` | a `pieces/*.piece` file not listed in the manifest |

`unpack` runs the full `verify` first and refuses to write output when any
failure is present. There is no `--force`.
