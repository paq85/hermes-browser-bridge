# Hermes Browser Bridge

Lets [Hermes Agent](https://github.com/NousResearch/hermes-agent) use your real,
signed-in Chrome or Edge through a browser extension, in the same spirit as the
browser extensions other AI assistants ship. No remote-debugging port, no "allow
remote debugging" prompt, no profile copying.

> Unofficial community project. It is not affiliated with or endorsed by Nous
> Research (Hermes Agent) or any other company named here.

```
Hermes Agent ──MCP (stdio)──> bridge/server.mjs ──WebSocket on 127.0.0.1──> extension ──chrome.debugger──> your tabs
```

## Install

This repository is a Hermes plugin (portable Agent Plugins v1 package:
`plugin.json` + `mcp.json` + a skill). Hermes needs nothing else: it starts the
bridge itself with its own bundled Node.js, and the bridge has no dependencies
to install (`ws` is vendored).

1. **Install the plugin**:

   ```bash
   hermes plugins install paq85/hermes-browser-bridge --enable
   ```

   Hermes asks you to confirm because this is not a catalog plugin. Read the
   code first if you like; it is small, and the only dependency (`ws`) is
   vendored.

   Hermes copies it to `<hermes home>\plugins\hermes-browser-bridge` and exposes
   the tools as `mcp__chrome__*` from the next session. Plugins are per Hermes
   profile; repeat with `hermes -p <profile> plugins install ...` for others.

2. **Load the extension**: open `chrome://extensions`, turn on *Developer mode*,
   click *Load unpacked* and pick the `extension` folder **inside the installed
   plugin** (on Windows `%LOCALAPPDATA%\hermes\plugins\hermes-browser-bridge\extension`).
   That copy holds `config.json`, the pairing the bridge writes on first start.

The pairing itself lives in `~/.hermes-browser-bridge/config.json`, shared by
all profiles, and is mirrored into the plugin's `extension` folder each time the
bridge starts.

After `hermes plugins update hermes-browser-bridge` the extension notices the
new version on disk and reloads itself within 30 seconds (from 0.3.0 on).

To use the bridge from another MCP client instead, point it at
`node bridge/server.mjs` (stdio).

### One-shot CLI and remote Desktop use

`bridge/cli.mjs` is a dependency-free, one-shot MCP client. It starts or reuses
the existing bridge, calls one tool, prints the MCP `result` as one JSON object,
and exits `0` on success, `1` for a tool/transport error, or `2` for invalid
usage:

```bash
node bridge/cli.mjs tabs_list '{}'
node bridge/cli.mjs wait '{"seconds":1}'
npm --prefix bridge run cli -- tabs_list '{}'
```

The arguments JSON is optional and defaults to `{}`. Image content remains
base64 JSON; large screenshots can exceed a terminal's output limit.
`npm --prefix bridge run test:cli` runs the isolated CLI tests, and
`npm --prefix bridge test` also exercises the CLI against a throwaway Chromium
browser.

For a remote Hermes Desktop session, use the CLI through local device execution
rather than expecting MCP tools to be forwarded:

1. Connect Desktop to the remote gateway and enable **Execution on this
   computer** (the **This computer** setting) for that agent. Keep command
   approvals enabled and grant this only to a trusted agent.
2. On the computer where Desktop and the browser are open, install the plugin,
   load the extension, switch it on, and locate `bridge/cli.mjs` in the installed
   plugin.
3. In the remote chat, invoke the local terminal with `device="user"` and the
   local absolute CLI path:

   ```text
   terminal(command="node <local-path>/bridge/cli.mjs tabs_list '{}'", device="user", timeout=90)
   ```

   On Windows, the device terminal uses Git Bash path syntax. The remote
   gateway does not need the browser plugin or a browser MCP server.
4. Start with `tabs_list` or `snapshot`, then use the returned refs and JSON
   `content`. If Desktop disconnects, do not fall back to the agent's machine.

This CLI is terminal-based, not automatic MCP forwarding. For first-class
`mcp__chrome__*` tools on a remote gateway, configure a separate SSH stdio or
authenticated HTTP MCP transport. Keep the WebSocket on loopback; do not expose
it publicly to work around remote access. Remote device execution can run local
commands; browser upload tools can also read local files, so keep the existing
site permissions and approval prompts in place.

## Using it

Ask Hermes to do something in your browser. The toolbar icon shows **ON** while
Hermes is connected. Tabs Hermes opens go into an orange "Hermes" tab group.

Tabs Hermes is working in get an orange frame.

**The "started debugging this browser" bar.** The browser shows this for any
extension that uses the debugger API, and an extension cannot hide it. This one
keeps it to a minimum:

- Reading pages, finding elements, filling fields, scrolling and navigating use
  ordinary script injection and never show the bar.
- Real mouse and keyboard input, screenshots, running page JavaScript, console
  and network capture, dialogs and file uploads need the debugger. The bar
  appears for those and goes away about 15 seconds after the last one (5 minutes
  while network capture is on for a tab).

To never see it, start the browser with `--silent-debugger-extension-api`
(add it to the shortcut's target). That flag hides the bar for every extension,
so only use it if you trust all your extensions that hold the debugger permission.

The popup has an **Allow Hermes** switch (off = Hermes cannot touch the browser)
and a **Release all tabs** button.

### Site permissions

By default Hermes must ask before it uses each site. The first time it touches a
site, a small window opens in the browser:

- **Always allow** remembers the site (and its subdomains).
- **Allow until I close the browser** allows it for this browser session.
- **Not now** refuses this time and asks again next time.
- **Never allow this site** blocks it until you remove the rule.

Hermes' call waits up to 45 seconds for your answer. In `tabs_list`, tabs on
sites you have not allowed show only their site name, not their title or
address. The popup lists every decision with a **Forget** link.

**To allow every site without being asked**, do either of these once:

- in the toolbar popup, under *Sites*, choose **Allow all sites without asking**;
- or, in any permission prompt, click **Allow all sites from now on**.

Hermes can then use any site immediately, and a call that was waiting on a
prompt goes ahead. Sites you blocked with **Never allow** stay blocked; use
**Forget** in the popup to unblock one. Choose **Ask me the first time…** in the
popup to go back to asking. The setting is kept across browser restarts.

## Tools

`status`, `tabs_list`, `tab_new`, `tab_close`, `tab_activate`, `resize_window`,
`navigate`, `snapshot`, `find`, `get_text`, `screenshot`, `zoom`, `click`
(single, double, triple, right), `hover`, `drag`, `type`, `press_key`, `scroll`,
`scroll_to`, `set_value`, `upload_file`, `upload_image`, `gif_recorder`,
`evaluate`, `console_messages`, `network_requests`, `handle_dialog`, `wait`,
`batch`.

`snapshot` returns an outline of the page with `[ref=eN]` ids that the
interaction tools accept. Screenshots are scaled to CSS pixels, so image
coordinates work directly as `x`/`y`.

**Embedded frames from other sites** (payment forms, embedded editors, video
players, captcha-free widgets) appear in `snapshot`, `find` and `get_text` like
the rest of the page; their elements have refs like `f12.e5` and work with every
tool. Clicks and typing are sent straight into the frame, so they work in
background tabs too.

### System clipboard

With `press_key`, use `ctrl+c` / `ctrl+v` (`cmd+c` / `cmd+v` on macOS) to copy
selected content or paste into the focused editor. Activate the tab first if
needed. These shortcuts use the browser machine's shared system clipboard,
not an agent-only buffer. `press_key` does not return the clipboard contents;
read the destination field after pasting if needed. Verified on Windows; on
Linux and macOS the bridge also sends the matching editing command (copy, cut,
paste, select all, undo, redo) with the shortcut, because the browser UI normally
does that step. If a copy still doesn't reach the clipboard on your setup, test
with a marker string and report it. Copy replaces the existing
clipboard, and paste shares its contents with the destination page.

**`upload_image`** gives the page your last screenshot (or an image file) as a
file input attachment, an image paste, or a drop. Its image paste is separate
from the system clipboard.

### Uploading files

`upload_file` uploads files from this computer the way a person would, without
the system file dialog ever appearing:

- **Upload buttons**: give it the button's ref. It clicks the button, catches the
  file picker the page opens, and answers it with the files. This works for
  hidden inputs behind styled buttons, labels, `showPicker()`, pickers opened
  after a short delay, inputs the page never adds to the document, shadow DOM,
  and frames from other sites, including in background tabs.
- **File inputs**: snapshots list the hidden ones too, under "Hidden file
  inputs", so they can be filled directly.
- **Drop zones** (marked `[drop-zone]` in snapshots): `via: "drop"` performs a
  real drag-and-drop with the files.
- **Editors and chat boxes**: `via: "paste"` pastes the files.
- **Pickers Hermes opened with a plain click** are reported in the click result,
  and `upload_file` with only `paths` answers them (or `cancel: true`).
- **File System Access pickers** (`showOpenFilePicker`, used by some web apps):
  answered once, with the files' contents. The page cannot save back to them,
  and they cannot be kept for later (a "recent files" list). Folder and save
  pickers (`showDirectoryPicker`, `showSaveFilePicker`) cannot be answered.
- **Safety rails**: a form's submit button is never clicked as if it were a
  file picker; disabled inputs are refused; a drop that nothing on the page
  takes cannot make the browser open your file as a page; files only go into
  an embedded frame from another site once that site is allowed too; network
  paths (`\\server\share`) are refused.

The result lists the files the page now holds. Files go by path, so size does
not matter and pages see the same events as with a real picker. When the
browser's **Allow access to file URLs** switch is off for the extension, files
go by content instead (up to 25 MB in total, events not marked as trusted), and
the popup says so.

**Your own file pickers are never taken over.** Picker capture is switched on
only for about 5 seconds after each of Hermes' own actions in a tab. A picker
you open yourself appears normally, and Hermes is only told that you have one
open. It cannot fill it. The one overlap: if you open a picker in the same tab
within those 5 seconds, it is caught and not shown to you; click again.

**`gif_recorder`** records the actions Hermes takes in a tab (one frame per
action, clicks marked with an orange circle) and saves an animated GIF to
`~/.hermes-browser-bridge/recordings/`.

## Security model

- The bridge listens on `127.0.0.1` only.
- The extension and bridge prove to each other that they hold the token in
  the pairing file (HMAC challenge both ways). Web pages and other extensions
  cannot connect. Keep it private; to rotate the token delete
  `~/.hermes-browser-bridge/config.json` and start a new Hermes session.
- Hermes acts with your logins. The tool instructions tell it to treat page
  content as untrusted and to ask before sending, buying or deleting, but that
  is guidance to the model, not an enforced limit. Site permissions are
  enforced by the extension: Hermes cannot read or act on a site you have not
  allowed. Only the extension's own pages can answer a permission prompt.
- Password field values are masked in snapshots.

### What you are trusting

Installing this gives an AI agent the ability to act in your signed-in browser.
Know the edges before you switch on **Allow all sites**:

- With all sites allowed, Hermes can use any logged-in account in that browser.
  It can run JavaScript in the page (`evaluate`), click, type and submit. Prefer
  the default ask-per-site mode, and block sites you never want it near (bank,
  email, admin consoles).
- `upload_file`, and `upload_image` with `path`, read files from this computer and
  hand them to the page. A prompt-injected agent could try to upload a private
  file to a site you allowed. Local-file pages (`file://`) count as the site
  "local files" and are allowed too in all-sites mode, if your browser's
  "Allow access to file URLs" switch is on for the extension.
- The extension requests broad permissions (`debugger`, `scripting`,
  `<all_urls>`, `webNavigation`, `tabs`, `tabGroups`) because driving arbitrary pages
  needs them. It makes no network requests except the local WebSocket to the
  bridge, and sends nothing anywhere else. It is loaded unpacked and is not
  published in any extension store.
- Anything on your computer that can read your user files can read the pairing
  token and drive the bridge. That is the same trust boundary as your own
  account.

Found a security problem? Please open a private security advisory on the
repository rather than a public issue.

## Limits

- Site permissions apply to the tab's own site: reading and clicking inside
  embedded frames from other sites is covered by the page's permission. Files,
  however, only go into an embedded frame from another site once that site is
  allowed too.
- Folder uploads go by content (up to 25 MB and 1,000 files): browsers do not
  list a folder handed over by an extension. Each file keeps its path inside
  the folder.
- Whole folders cannot be dropped or pasted, only files.
- Some closed-source web apps may ignore pasted or content-passed files because
  those events are not marked as trusted. Uploads by path, and drops, are
  trusted.
- Pages that open their picker more than 5 seconds after the click get no
  picker at all. This is the browser's rule, and it applies to people too.
- `chrome://` pages, the Web Store and other extensions' pages cannot be controlled.
- One browser profile at a time: the most recently connected extension wins.
- After Hermes starts, the extension can take up to 30 seconds to connect; the
  first tool call waits for it.

## Test

`cd bridge && npm test` loads the extension into a throwaway Chromium profile
and drives it through the bridge (needs a Playwright Chromium or Chrome for
Testing; branded Chrome no longer accepts `--load-extension`).

## License

MIT, see [LICENSE](LICENSE). Includes the MIT-licensed `ws` library.
