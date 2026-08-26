# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- PostgreSQL database support with connection pooling.
- Database type selector (MySQL / PostgreSQL) in connection form.
- Initial open-source release of Tup DB Client.
- Updated documentation (README, CONTRIBUTING, LICENSE).

## [0.1.0] - 2026-05-05

### Added

- Cross-platform desktop database client built with Electron 41.x.
- MySQL database support with connection pooling.
- SQLite database support via sql.js (WASM).
- Secure password storage using Electron's safeStorage API.
- Query editor with SQL syntax-friendly editing.
- Results viewer with sortable, filterable table display.
- Query history with one-click recall and CSV/JSON export.
- Table management (browse, structure preview, pin favorites, edit records).
- Built-in MCP (Model Context Protocol) server for AI integration.
- JSON-RPC API exposed on `localhost:3456` with authentication.
- Dark theme UI with responsive desktop interface.
- Persistent local storage for connections and history.
- Vue 3 + TypeScript frontend with Pinia state management.
- Vitest unit testing setup.
- Electron-Vite build configuration.
