# iCloud Passwords+

A patch for Apple's **iCloud Passwords** extension for Brave and other Chromium browsers. It gives the extension a native-feeling popup, suggests strong passwords without opening the Passwords app, and fixes a set of bugs.

This repository does **not** contain Apple's code. `build.mjs` downloads the official extension from the Chrome Web Store, applies the changes in [`patches/`](patches/) and [`overlay/`](overlay/), and writes the result to `dist/`. The build keeps Apple's extension ID, so macOS's built-in password helper accepts it like the store version.

<p>
  <img src="docs/popup-light.png" width="300" alt="Popup with saved accounts, Use Strong Password and the generated-password safety net">
  <img src="docs/popup-dark.png" width="300" alt="The same popup in dark mode">
</p>
<p>
  <img src="docs/in-page-list.png" width="420" alt="In-page list on a sign-up form offering Use Strong Password">
  <img src="docs/verification-code.png" width="300" alt="Verification code entry">
</p>

## What changes

**Native look on macOS and Windows**
- Popup, in-page list and settings follow the system: on macOS the system font, accent-filled menu selection and focus ring; on Windows 11 Segoe UI, Fluent surfaces, a subtle selection with an accent pill, and underlined text boxes.
- Windows contrast themes and reduced-motion are respected.
- Texts that say "Chrome" name the browser you are actually using (Brave, Microsoft Edge…).

**AI agents**
- Claude, Codex and other agents can sign you in with your saved logins without ever seeing a password. See [AI agents](#ai-agents-mcp-and-cli).

**Popup**
- Restyled as a native light/dark bubble: system font, settings button, no fake title bar or close button. Rows match the in-page list.
- The popup re-rendered whenever it regained focus, which wiped a half-typed code and made the list flicker. It no longer does.
- Every iframe on the page raced to overwrite the popup. It now picks one frame: the top frame first, then the most relevant form.
- Pressing Enter with nothing selected closed the popup. It no longer does.
- Closing the popup (for example, to read the code on your Mac) no longer cancels the pending code.
- A wrong code now says so, and a new code is sent automatically.
- Removed the "Open This Page in Safari" rows.

**Strong passwords, without the Passwords app**
- On sign-up and change-password fields, the in-page list and the popup offer **Use Strong Password**. They show the password before you pick it, and that's the one that gets filled.
- Passwords are generated locally with `crypto.getRandomValues` in Safari's format (`xxxxxx-xxxxxx-xxxxxx`, about 71 bits). When the site's [`passwordrules`](https://developer.apple.com/password-rules/) or `maxlength` don't allow that format, a compliant password is generated instead.
- The password and confirm fields are filled through Apple's own fill path. The extension's existing save-on-submit flow then stores the password in iCloud Keychain.
- The last generated password for each site stays in session memory until the browser quits. The popup shows it blurred with a **Copy** button, in case a site's submit isn't detected.
- It's only offered once the extension is paired, so it never generates a password that can't be saved.

**In-page list and bug fixes**
- Opaque native dropdown instead of the translucent macOS panel. The dark-mode colors now update correctly when the theme changes.
- Placed like Safari's AutoFill menu: as wide as the field (up to 440 px), just below it, above it when there's more room there, and always inside the window. Apple's list was as narrow as its longest name and could run off the bottom or right edge.
- Each account shows a key, the username and the website on its own line. The selected row uses the macOS highlight, and the header stays put while a long list scrolls.
- The list showed once and never again on pages that replace their field when you click it (x.com, Roblox), and on any page with a second login form. Fixed.
- On pages whose fields sit in a shadow root (Reddit), the list stayed open over the password field after you clicked away, and typing didn't narrow it. Fixed.
- Sign-up forms with a single password field and fields for your name or birthday (Facebook) were read as logins, so they offered your accounts instead of a strong password. Fixed.
- Usernames containing `&`, `#` or `%` broke the list. Fixed.
- Apple's build calls `parsePasswordRules` but never ships it, so reading a form threw on any page whose password field has a `passwordrules` attribute. That call is now guarded.
- While a code is pending, the list offers pairing instead of failing silently.
- Sign-ins that ask for the email alone first ("Continue", "Next", "Continuar", "Siguiente", "Iniciar sesión") now get the list. Apple read a lone email box as a search or sign-up form and never offered it.
- Clicking a field that already has focus reopens the list after Esc, a scroll or a resize closed it.
- Two code paths called `window.alert`, which does not exist in a service worker, and threw. They now open the popup.
- Internal pages are recognised whatever scheme the browser gives them, not only `chrome:` and `edge:`.

**Verification codes**
- The code list has an **×** that hides it on that page until you reload.

## Install

You need macOS with iCloud Keychain, a Chromium browser where Apple's extension already works, [Node.js](https://nodejs.org) 18 or later, and git.

```bash
npx github:jvallejoarguez/icloud-passwords-plus
```

This builds the extension into `~/Library/Application Support/iCloud Passwords+` and copies that path to your clipboard.

1. Open your browser's extensions page (`brave://extensions`, `chrome://extensions`, …) and turn on **Developer mode**.
2. Remove the Web Store **iCloud Passwords**. Both copies share one ID, so the browser won't load both.
3. Click **Load unpacked**. The Library folder is hidden in the picker, so press ⌘⇧G, paste the path and press Return.
4. Click the toolbar key and enter the code your Mac shows.

### Update

Unpacked extensions don't auto-update. Run the same command again, then click reload on the extensions page. That picks up the latest version of both this patch and Apple's extension. If Apple changes the code enough that the patch no longer applies, the build stops with a message and leaves your installed copy as it was. Please open an issue when that happens.

### Build from a clone

```bash
git clone https://github.com/jvallejoarguez/icloud-passwords-plus.git
cd icloud-passwords-plus
node build.mjs
```

This builds into `dist` instead. To update, run `git pull && node build.mjs`.

## Which browsers work

The extension runs in any Chromium browser. Whether passwords arrive depends on Apple's helper, which only starts for browsers it trusts:

- **macOS**: Chrome and Edge (all channels), plus any browser signed with Apple's browser passkey entitlement (`com.apple.developer.web-browser.public-key-credential`). Brave and Helium have it. Check another browser with `codesign -d --entitlements - /Applications/<Browser>.app`. A plain Chromium build is refused by macOS, and nothing in the extension can change that.
- **Windows**: needs iCloud for Windows, which registers its helper for Chrome and Edge. The Windows look and the agent bridge's Windows install have not been tested on a Windows machine yet.

The agent bridge's `install` (below) also points the other installed browsers at Apple's helper, which is registered only in Chrome's folder on macOS and only for Chrome and Edge on Windows. Firefox is not covered: use Apple's own Firefox add-on there.

## Optional local pairing button (macOS and Brave)

Manual pairing stays unchanged. For an optional **Enter code from this Mac** button, install the separate local helper explicitly (requires Xcode Command Line Tools):

```bash
node "$HOME/Library/Application Support/iCloud Passwords+/pairing/install.mjs"
```

For a build from a clone, use `node dist/pairing/install.mjs`. Reload the extension. In the Brave toolbar's pairing popup, click the button and review macOS’s Accessibility request for **iCloud Passwords+ Pairing Helper**. Once granted, click the popup button again. No web page, CLI or MCP tool triggers it. The helper looks only in the system Passwords helper’s single unminimized window. If none or more than one matches, pair manually. The code is used for the current challenge and is not placed in the popup, sent to a website, copied to the clipboard, or logged. The operating system permission can be revoked in **System Settings → Privacy & Security → Accessibility**.

This is a convenience for the macOS pairing code, not for a website’s two-factor code. The optional helper is a separate per-user installation and never runs by default or on browser startup.

## AI agents (MCP and CLI)

Agents such as Claude or Codex can sign you in with your saved logins, without ever seeing a password. The bridge is one dependency-free Node script inside the built extension:

```bash
node "$HOME/Library/Application Support/iCloud Passwords+/agent/icloud-passwords.mjs" install
```

From a clone it is `node dist/agent/icloud-passwords.mjs install`. That registers the bridge with every Chromium browser on the computer and prints the command to add the MCP server to each agent. Reload the extension afterwards. `uninstall` removes it.

| Tool | What it does |
| --- | --- |
| `passwords_status` | Which browsers are connected and paired. |
| `list_logins` | Usernames saved for the sign-in page that is open. |
| `fill_login` | Fills username and password into that page. `submit: true` also submits. |
| `fill_verification_code` | Fills the saved two-factor code into the code field. |

Each tool takes an optional `url` (or hostname) to pick the tab; the default is the active tab. Agents without MCP can call the same tools from a shell: `status`, `logins [url]`, `fill [url] [--username <name>] [--submit]`, `code [url]`.

How it stays safe with no prompts:

- The password goes from Apple's helper to the extension to the page, the same path as clicking a row in the popup. It is never sent to the bridge or the agent; replies carry usernames only.
- The site is the tab's real address, not one the agent supplies, so a login is only filled on the site it was saved for.
- The bridge is a native-messaging host that only this extension can start. Its socket lives in `~/.icloud-passwords-plus` (owner-only) and every request needs a token stored there.
- **Settings → Let AI Agents Fill Logins** turns it off (on by default once the bridge is installed), shows whether the bridge is connected, and lists the last 20 fills. A filled tab gets an **AI** badge on the toolbar icon.
- Pairing and Touch ID / Windows Hello still happen as usual. An unpaired browser answers `needs_pairing` and opens the popup for the code.

Limits: anything running as your user can ask for a fill, and whoever drives the page afterwards can read what was filled into it, as with any autofill. The tools act on pages that are already open; they don't open them.

## How it works

The extension talks to macOS's `PasswordManagerBrowserExtensionHelper` through Chrome native messaging. Each browser session is unlocked with a 6-digit code (an SRP key exchange). A content script classifies forms, shows the in-page list in an extension iframe, and saves credentials when a form is submitted.

The build pins Prettier 3.3.3 to format Apple's minified sources so the patch applies with readable context. It also replaces `page_popup.html` and `style.css`, adds the agent bridge under `agent/`, adds the new strings for English and Spanish, and renames the extension to "iCloud Passwords+".

## License

The build script, patch, overlay files and screenshots are under the [MIT License](LICENSE). Apple's extension is downloaded from the Chrome Web Store at build time and stays under Apple's terms.

Not affiliated with or endorsed by Apple Inc. iCloud and iCloud Keychain are trademarks of Apple Inc.
