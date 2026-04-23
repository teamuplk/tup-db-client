# DB Client

A modern, cross-platform desktop database client for MySQL and SQLite with built-in MCP server support.

This application was mainly built for internal organisation use, allowing our AI agents to connect and explore the databases across our full stack of applications.

## Features

### Multi-Database Support
- Connect to **MySQL** databases with connection pooling
- Work with **SQLite** databases locally
- Secure connections with SSL/TLS support
- Save and manage multiple connection profiles

### Integrated MCP Server
Built-in **Model Context Protocol (MCP)** server that exposes your database as a programmable API. Perfect for AI integration and automation:

```json
// Start MCP server on port 3456, then call tools:
POST /mcp
{
  "jsonrpc": "2.0",
  "method": "tools/call",
  "params": {
    "name": "list_tables",
    "arguments": {
      "connectionId": "abc123",
      "database": "myapp"
    }
  }
}
```

Available MCP tools:
- `list_connections` - List all saved connections
- `list_databases` - List databases in a connection
- `list_tables` - List tables in a database
- `describe_table` - Get table structure (columns, types)
- `execute_query` - Run arbitrary SQL queries

### Query Editor
- Write and execute SQL queries
- View results in a sortable table
- Query history with one-click recall
- Export results to **CSV** or **JSON**

### Table Management
- Browse tables with structure preview
- **Pin frequently used tables** for quick access
- Add, edit, and delete records via UI
- Auto-detect column types (text, number, date, datetime)

### Desktop Features
- Cross-platform (Windows, macOS, Linux)
- Persistent local storage
- Dark theme UI

## Tech Stack

- **Electron** - Desktop framework
- **Vue 3** + TypeScript - UI framework
- **Pinia** - State management
- **mysql2** - MySQL driver
- **sql.js** - SQLite (WASM)

## Getting Started

```bash
# Install dependencies
npm install

# Run in development mode
npm run dev

# Build for production
npm run build

# Package as desktop app
npm run package
```

## Project Structure

```
src/
├── main/                 # Electron main process
│   ├── index.ts         # App entry point
│   ├── connection-manager.ts   # Database connections
│   └── mcp-server.ts    # MCP JSON-RPC server
├── preload/             # Preload scripts
└── renderer/           # Vue.js frontend
    └── src/
        └── components/  # UI components
```

## Using the MCP Server

1. Open the app and connect to a database
2. Click "MCP" in the sidebar to start the server
3. The server runs on `localhost:3456` by default
4. Make JSON-RPC calls to control your database programmatically

Example with curl:
```bash
# List connections
curl -X POST http://localhost:3456/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"list_connections"}'

# Execute a query
curl -X POST http://localhost:3456/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","method":"execute_query","params":{"connectionId":"abc","database":"test","sql":"SELECT * FROM users"}}'
```

## License

[MIT](LICENSE)
