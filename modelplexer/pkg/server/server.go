package server

import (
	"fmt"
	"log/slog"
	"net/http"

	"github.com/cohix/modelplexer/pkg/config"
)

type Server struct {
	config *config.Config
	extra  map[string]http.Handler
}

// New returns a new server
func New(config *config.Config) (*Server, error) {
	s := &Server{
		config: config,
		extra:  map[string]http.Handler{},
	}

	return s, nil
}

// Handle registers an additional handler to be served alongside the configured routes
func (s *Server) Handle(path string, handler http.Handler) {
	s.extra[path] = handler
}

// Start starts the server
func (s *Server) Start() error {
	mux := http.NewServeMux()

	for _, r := range s.config.Routes {
		mux.HandleFunc(r.Path, s.handlerForRoute(r))
	}

	for path, h := range s.extra {
		mux.Handle(path, h)
	}

	srv := &http.Server{
		Handler: mux,
		Addr:    ":4141",
	}

	slog.Info("starting server", "addr", srv.Addr)

	if err := srv.ListenAndServe(); err != nil {
		return fmt.Errorf("failed to ListenAndServe: %w", err)
	}

	return nil
}
