<p align="center">
  <img src="design/icon.svg" width="112" alt="">
</p>

<h1 align="center">Delve</h1>

<p align="center">A fast, quiet HTTP client for macOS. No account, no sync, no environments.</p>

![Delve with a GitHub API request on the left and its JSON response on the right](docs/screenshot.png)

- **Every request is complete.** It holds its full URL and values, so you can read it, send it or copy it as code without setting anything up first.
- **Copy as code.** cURL, JavaScript, Python, Go or Rust, ready to run.
- **Follow links.** ⌘-click a link in a response to open it as a new request.
- **Your files, on your Mac.** Projects are folders and requests are JSON files, so they work with git.
- **Bring what you have.** Import from Postman, OpenAPI, Insomnia, Bruno, HAR or cURL.
- **Works with agents.** A built-in MCP server lets Claude, Cursor and others turn API docs into a project.

## Install

1. Download the DMG from the [latest release](../../releases/latest) and drag Delve into Applications. It needs a Mac with Apple Silicon and macOS 12 or later.
2. Open Delve. macOS will block it the first time, because the app isn't notarized by Apple.
3. Go to **System Settings → Privacy & Security**, scroll down and click **Open Anyway**. You only do this once per version.

You can also [build it from source](#development).

## Import

| From | Formats |
| --- | --- |
| Postman | Collections v2.0 and v2.1, with environments |
| OpenAPI | OpenAPI 3 and Swagger 2, in JSON or YAML |
| Insomnia | v4 and v5 exports |
| Bruno | JSON export |
| Other | HAR files, or a pasted cURL command |

You can also paste a link to an API spec, such as `https://api.example.com/openapi.json`. If it needs a token, Delve asks for it, uses it for the download and doesn't save it.

If an API comes as one long list, Delve can group it into folders by path.

`{{variables}}` are replaced with their exported values. For a Postman environment, choose its file together with the collection. Scripts and tests aren't imported.

## Connect an agent

**Settings → Connect an Agent** sets up Claude Code, Codex, Cursor or any other MCP client. Then ask for something like:

> Read the docs at https://example.com/docs and add every endpoint to a new Delve project, grouped in folders.

It works whether or not Delve is open. When it is, changes appear as they're made, and Settings shows which agents are connected.

| Tool | What it does |
| --- | --- |
| `list_projects` | Lists projects, folders and requests |
| `read_requests` | Reads requests in full |
| `create_project` | Creates a project, with an icon and color |
| `add_requests` | Adds many requests at once, creating folders as needed |
| `update` | Edits, renames and moves |

Agents can't send or delete requests through Delve.

**What agents can see.** Auth values are replaced with `__HIDDEN__`, and so are headers, params and form fields with names like `token` or `api_key`. They're kept when an agent edits the request, and a request that holds one can't be pointed at another host. Secrets in a JSON or text body, in a URL path or in notes are **not** hidden.

## Where things are saved

| What | Where |
| --- | --- |
| Projects | `~/Delve`, which you can change in Settings |
| Tabs, history and settings | `~/Library/Application Support/app.delve.client` |

> [!WARNING]
> Tokens and passwords are saved in these files as plain text, readable only by your macOS user. Check a project for them before you push it to a shared repo. Copied code includes them too, so it runs as is.

## Website icons

Projects take their icon from the website behind their API: `api.example.com`, then `example.com`. Delve asks that site directly, once, and keeps the icon in the project folder. Local addresses are never asked. You can pick another icon by editing the project, or turn this off in Settings.

## Updates

Delve asks GitHub once a day whether there's a newer release. Nothing is downloaded until you click **Update**, and only files signed with Delve's own key are installed. You can turn the check off in Settings.

## Development

You need [Rust](https://rustup.rs), [Node.js](https://nodejs.org), [pnpm](https://pnpm.io) and Xcode's command line tools (`xcode-select --install`).

```sh
pnpm install
pnpm app:dev      # run the app
pnpm app:build    # build the DMG into release/
pnpm dev          # only the UI, in a browser at localhost:1430, on made-up data
```

Run the tests with `pnpm test` and `cd src-tauri && cargo test`.

Delve is built with [Tauri](https://tauri.app), Rust and React.

```
src/
  components/   UI
  lib/          URLs, auth and bodies, cURL and other code, app state (store.ts)
  lib/import/   one file per format
src-tauri/src/
  http.rs       sending requests, timing, decoding
  store.rs      projects on disk
  mcp.rs        MCP server
  update.rs     updates from GitHub releases
  lib.rs        commands, menu, settings
```

## License

[MIT](LICENSE)
