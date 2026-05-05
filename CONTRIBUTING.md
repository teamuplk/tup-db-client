# Contributing

Thank you for your interest in contributing to Tup DB Client! This document outlines the guidelines for contributing.

Note: We are not actively accepting contributions at the moment. That said, if you have a change, improvement, or idea that you think would be useful, please feel free to open an issue or submit a pull request — contributions are welcome and we will review submissions as time permits.

## How to contribute

### Reporting issues

If you find a bug or have a feature request, please [open an issue](https://github.com/teamuplk/tup-db-client/issues) with:

- A clear, descriptive title
- Steps to reproduce the issue (for bugs)
- Expected vs. actual behavior
- Any relevant environment details (Node.js version, OS, etc.)

### Suggesting changes

1. **Fork** the repository.
2. **Create a feature branch** from `main`:
   ```bash
   git checkout -b feature/my-feature
   ```
3. **Make your changes**, keeping code style consistent.
4. **Test your changes**:
   ```bash
   npm run test:run
   npm run build
   ```
5. **Commit** using clear, descriptive messages:
   ```bash
   git commit -m "feat: add support for custom queries"
   ```
6. **Push** to your fork and open a pull request against `main`.

### Pull request guidelines

- Keep PRs focused on a single change — split unrelated changes into separate PRs.
- Include a clear description of what the PR does and why.
- Reference any related issues.
- Ensure the build passes (`npm run build`).
- Update documentation (README, etc.) if your change affects the user-facing contract.

## Development setup

```bash
git clone https://github.com/teamuplk/tup-db-client.git
cd tup-db-client
npm install
```

Run in development mode:

```bash
npm run dev
```

## Code style

- The project uses **TypeScript** for all code.
- Follow existing code conventions and patterns.
- Run `npm run build` before committing to ensure everything compiles.
- Add/update tests when making changes.

## Testing

The project uses Vitest for unit testing:

```bash
# Run tests once
npm run test:run

# Run tests in watch mode
npm run test
```

## MCP Server changes

If your change modifies the MCP server API (tools, methods, or response format), make sure to:

1. Update the **MCP Server** section in `README.md`.
2. Update any example code or API documentation.
3. Test the MCP server with curl or an AI agent.

## License

By contributing, you agree that your contributions will be licensed under the MIT License.
