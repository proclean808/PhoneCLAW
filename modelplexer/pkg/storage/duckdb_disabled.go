//go:build noduckdb

package storage

import "log/slog"

// newDuckDBStorage is used when built with -tags noduckdb (e.g. pure-Go builds for Android/Termux,
// where the prebuilt glibc DuckDB static library cannot be linked)
func newDuckDBStorage(config map[string]string) Storage {
	slog.Warn("duckdb storage unavailable: built with noduckdb tag")
	return nil
}
