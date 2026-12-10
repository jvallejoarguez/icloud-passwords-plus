#!/usr/bin/env node
// iCloud Passwords+ agent bridge. One file, no dependencies.
//
//   install | uninstall      register the bridge with every Chromium browser on this computer
//   mcp                      MCP server over stdio (what Claude, Codex and other agents launch)
//   status                   same tools from a shell, for agents without MCP:
//   logins [url]
//   fill [url] [--username <name>] [--submit] [--browser <name>]
//   code [url]
//   host                     native-messaging host (started by the browser, never by hand)
//
// agent  <- stdio ->  mcp  <- local socket ->  host  <- native messaging ->  extension
// Passwords never travel on any of these hops: the extension fills them into the page itself.
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "com.icloud_passwords_plus.agent";
const APPLE_HOST = "com.apple.passwordmanager";
const ORIGIN = "chrome-extension://pejdijmoenmkgeppbflobdenhhabjlaj/";
const WIN = process.platform === "win32";
const SCRIPT = fileURLToPath(import.meta.url);
const DIR = join(os.homedir(), ".icloud-passwords-plus");
// The node on PATH that is this very binary (a stable symlink survives upgrades; the versioned real path doesn't).
const NODE =
  (process.env.PATH ?? "")
    .split(delimiter)
    .map((folder) => join(folder, WIN ? "node.exe" : "node"))
    .find((file) => {
      try {
        return fs.realpathSync(file) === fs.realpathSync(process.execPath);
      } catch {}
    }) ?? process.execPath;
const VERSION = JSON.parse(fs.readFileSync(join(dirname(SCRIPT), "..", "manifest.json"), "utf8")).version;

// Where each Chromium browser looks for per-user native-messaging hosts.
const MAC_BROWSERS = [
  "Google/Chrome",
  "Google/Chrome Beta",
  "Google/Chrome Canary",
  "Google/Chrome for Testing",
  "Chromium",
  "BraveSoftware/Brave-Browser",
  "BraveSoftware/Brave-Browser-Beta",
  "Microsoft Edge",
  "Microsoft Edge Beta",
  "Vivaldi",
  "Arc/User Data",
  "Dia/User Data",
  "com.operasoftware.Opera",
  "net.imput.helium",
  "Comet",
];
const WIN_BROWSERS = ["Google\\Chrome", "Microsoft\\Edge", "BraveSoftware\\Brave-Browser", "Vivaldi", "Chromium"];

function lines(stream, onMessage) {
  let buffer = "";
  stream.on("data", (chunk) => {
    buffer += chunk;
    for (let end; (end = buffer.indexOf("\n")) >= 0; buffer = buffer.slice(end + 1)) {
      let message;
      try {
        message = JSON.parse(buffer.slice(0, end));
      } catch {
        continue;
      }
      onMessage(message);
    }
  });
}

// ---------- host: one per running browser ----------
function runHost() {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  const token = randomBytes(24).toString("hex");
  const endpoint = WIN ? `\\\\.\\pipe\\icloud-passwords-plus-${process.pid}` : join(DIR, `${process.pid}.sock`);
  const info = join(DIR, `${process.pid}.json`);
  const pending = new Map();
  let sequence = 0;

  const toBrowser = (message) => {
    const body = Buffer.from(JSON.stringify(message));
    const head = Buffer.alloc(4);
    head.writeUInt32LE(body.length);
    process.stdout.write(Buffer.concat([head, body]));
  };
  const quit = () => {
    for (const file of WIN ? [info] : [info, endpoint]) fs.rmSync(file, { force: true });
    process.exit(0);
  };

  let input = Buffer.alloc(0);
  process.stdin.on("data", (chunk) => {
    input = Buffer.concat([input, chunk]);
    while (input.length >= 4 && input.length >= 4 + input.readUInt32LE(0)) {
      const length = input.readUInt32LE(0);
      const message = JSON.parse(input.subarray(4, 4 + length));
      input = input.subarray(4 + length);
      if (message.hello) {
        // Only this user can read the token that every request must carry.
        fs.writeFileSync(info, JSON.stringify({ endpoint, token, pid: process.pid, ...message.hello }), { mode: 0o600 });
        toBrowser({ hello: true });
      } else {
        pending.get(message.id)?.(message);
        pending.delete(message.id);
      }
    }
  });
  process.stdin.on("end", quit);
  process.on("SIGTERM", quit);
  process.on("SIGINT", quit);

  if (!WIN) fs.rmSync(endpoint, { force: true });
  net
    .createServer((socket) => {
      socket.on("error", () => {});
      lines(socket, ({ id, token: given, method, params, client }) => {
        if (given !== token) return socket.destroy();
        const forwarded = ++sequence;
        pending.set(forwarded, ({ result, error }) => socket.write(JSON.stringify({ id, result, error }) + "\n"));
        toBrowser({ id: forwarded, method, params, client });
      });
    })
    .listen(endpoint);
}

// ---------- client: talks to every running browser ----------
function hosts() {
  let files = [];
  try {
    files = fs.readdirSync(DIR).filter((name) => /^\d+\.json$/.test(name));
  } catch {}
  return files.flatMap((name) => {
    try {
      const host = JSON.parse(fs.readFileSync(join(DIR, name), "utf8"));
      process.kill(host.pid, 0);
      return [host];
    } catch {
      fs.rmSync(join(DIR, name), { force: true });
      return [];
    }
  });
}

function ask(host, method, params, client) {
  return new Promise((resolve) => {
    const socket = net.connect(host.endpoint);
    socket.on("error", (e) => resolve({ error: "unreachable", message: e.message }));
    socket.on("close", () => resolve({ error: "unreachable" }));
    lines(socket, ({ result, error }) => {
      resolve(error ? { error } : result);
      socket.end();
    });
    socket.write(JSON.stringify({ id: 1, token: host.token, method, params, client }) + "\n");
  });
}

async function call(method, { browser, ...params } = {}, client = "cli") {
  const running = hosts().filter((host) => !browser || host.browser?.toLowerCase().includes(browser.toLowerCase()));
  if (!running.length)
    return {
      error: "not_connected",
      message:
        "No browser with iCloud Passwords+ is connected. The browser must be open with the extension loaded, 'Let AI agents fill logins' on in its settings, and `icloud-passwords.mjs install` run once.",
    };
  const statuses = await Promise.all(
    running.map(async (host) => ({ host, ...(await ask(host, "status", {}, client)) })),
  );
  if (method === "status") return { browsers: statuses.map(({ host, ...status }) => status) };
  // Unpaired browsers are tried only when no paired one is running, so only then does a pairing prompt appear.
  const paired = statuses.filter((status) => status.paired);
  const results = [];
  for (const { host } of paired.length ? paired : statuses.slice(0, 1)) {
    const result = { browser: host.browser, ...(await ask(host, method, params, client)) };
    if (result.filled || result.usernames) return result;
    results.push(result);
  }
  return results.find((result) => result.reason) ?? results.find((result) => result.error !== "no_tab") ?? results[0];
}

// ---------- MCP ----------
const target = {
  url: {
    type: "string",
    description: "URL or hostname of the tab to act on, e.g. github.com. Defaults to the browser's active tab.",
  },
  browser: {
    type: "string",
    description: "Only when several browsers are open and the wrong one answers: Chrome, Brave, Edge…",
  },
};
const TOOLS = [
  {
    name: "passwords_status",
    method: "status",
    description:
      "Check that iCloud Passwords+ is connected and paired in the user's browsers. Use it when another tool returns not_connected or needs_pairing.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "list_logins",
    method: "list_logins",
    description:
      "List the usernames saved in the user's iCloud Keychain for the sign-in page open in their browser. Returns usernames only, never passwords.",
    inputSchema: { type: "object", properties: target },
  },
  {
    name: "fill_login",
    method: "fill_login",
    description:
      "Sign the user in: fill their saved username and password from iCloud Keychain into the sign-in page open in their browser. The password goes straight into the page and is never returned to you, so never ask the user for it. It only fills on the site the login was saved for. With several saved usernames and none given, it returns them for you to choose. On two-step sign-ins it fills the username first; advance and call it again for the password.",
    inputSchema: {
      type: "object",
      properties: {
        ...target,
        username: { type: "string", description: "Which saved username to use. Optional when only one is saved." },
        submit: { type: "boolean", description: "Submit the form after filling (default false)." },
      },
    },
  },
  {
    name: "fill_verification_code",
    method: "fill_code",
    description:
      "Fill the current two-factor verification code (TOTP) saved in iCloud Keychain into the code field of the page open in the user's browser. The code is never returned to you.",
    inputSchema: {
      type: "object",
      properties: { ...target, username: { type: "string", description: "Account the code belongs to. Optional." } },
    },
  },
];
const INSTRUCTIONS =
  "Signs the user in to websites with the logins saved in their iCloud Keychain, through the iCloud Passwords+ extension in their own browser (Chrome, Brave, Edge and other Chromium browsers). When you are driving the user's browser and reach a sign-in page, call fill_login (with submit: true to finish in one step) instead of asking for credentials or typing them. If a verification code is requested next, call fill_verification_code. Passwords and codes are filled by the extension and never returned to you. The tools act on a page already open in the user's browser; they do not open pages.";

function runMcp() {
  let client = "mcp";
  lines(process.stdin, async ({ id, method, params }) => {
    const reply = (payload) => id !== undefined && process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...payload }) + "\n");
    if (method === "initialize") {
      client = params?.clientInfo?.name ?? client;
      return reply({
        result: {
          protocolVersion: params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "icloud-passwords", version: VERSION },
          instructions: INSTRUCTIONS,
        },
      });
    }
    if (method === "ping") return reply({ result: {} });
    if (method === "tools/list") return reply({ result: { tools: TOOLS.map(({ method, ...tool }) => tool) } });
    if (method === "tools/call") {
      const tool = TOOLS.find((tool) => tool.name === params?.name);
      if (!tool) return reply({ error: { code: -32602, message: `Unknown tool: ${params?.name}` } });
      const result = await call(tool.method, params.arguments, client);
      return reply({ result: { content: [{ type: "text", text: JSON.stringify(result) }], isError: !!result.error } });
    }
    reply({ error: { code: -32601, message: `Method not found: ${method}` } });
  });
}

// ---------- install ----------
const registryKey = (browser, host) => `HKCU\\Software\\${browser}\\NativeMessagingHosts\\${host}`;
function registryValue(key) {
  try {
    return /REG_SZ\s+(.+)/.exec(execFileSync("reg", ["query", key, "/ve"], { encoding: "utf8" }))?.[1].trim();
  } catch {}
}

function install() {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  // Browsers start hosts with a bare PATH, so the wrapper pins this Node and this script.
  const wrapper = join(DIR, WIN ? "host.bat" : "host");
  fs.writeFileSync(
    wrapper,
    WIN
      ? `@echo off\r\n"${NODE}" "${SCRIPT}" host %*\r\n`
      : `#!/bin/sh\nexec "${NODE}" "${SCRIPT}" host "$@"\n`,
    { mode: 0o755 },
  );
  const manifest = JSON.stringify(
    { name: HOST, description: "iCloud Passwords+ agent bridge", path: wrapper, type: "stdio", allowed_origins: [ORIGIN] },
    null,
    2,
  );
  const done = [];
  if (WIN) {
    const file = join(DIR, `${HOST}.json`);
    fs.writeFileSync(file, manifest);
    // iCloud for Windows registers Apple's helper for Chrome and Edge only: share it with the other browsers.
    const apple = ["HKCU", "HKLM"]
      .flatMap((hive) => ["Google\\Chrome", "Microsoft\\Edge"].map((b) => registryKey(b, APPLE_HOST).replace("HKCU", hive)))
      .map(registryValue)
      .find(Boolean);
    for (const browser of WIN_BROWSERS) {
      execFileSync("reg", ["add", registryKey(browser, HOST), "/ve", "/t", "REG_SZ", "/d", file, "/f"]);
      if (apple && !registryValue(registryKey(browser, APPLE_HOST)))
        execFileSync("reg", ["add", registryKey(browser, APPLE_HOST), "/ve", "/t", "REG_SZ", "/d", apple, "/f"]);
      done.push(browser.split("\\").pop());
    }
  } else {
    const support = join(os.homedir(), "Library", "Application Support");
    const apple = `/Library/Google/Chrome/NativeMessagingHosts/${APPLE_HOST}.json`;
    for (const browser of MAC_BROWSERS) {
      if (!fs.existsSync(join(support, browser))) continue;
      const folder = join(support, browser, "NativeMessagingHosts");
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(join(folder, `${HOST}.json`), manifest);
      // macOS registers Apple's helper for Chrome only: link it for browsers that don't read Chrome's folder.
      const link = join(folder, `${APPLE_HOST}.json`);
      if (browser !== "Google/Chrome" && fs.existsSync(apple) && !fs.existsSync(link)) fs.symlinkSync(apple, link);
      done.push(browser);
    }
  }
  const run = `"${NODE}" "${SCRIPT}"`;
  console.log(`Registered for: ${done.join(", ") || "no Chromium browser found"}

Reload the extension (or restart the browser), then connect your agents:

  Claude Code     claude mcp add --scope user icloud-passwords -- ${run} mcp
  Codex           codex mcp add icloud-passwords -- ${run} mcp
  Claude Desktop  add to claude_desktop_config.json under "mcpServers":
                  "icloud-passwords": { "command": ${JSON.stringify(NODE)}, "args": [${JSON.stringify(SCRIPT)}, "mcp"] }
  Any other agent with a shell (ChatGPT, scripts):
                  ${run} fill github.com --submit`);
}

function uninstall() {
  if (WIN) {
    for (const browser of WIN_BROWSERS)
      try {
        execFileSync("reg", ["delete", registryKey(browser, HOST), "/f"], { stdio: "ignore" });
      } catch {}
  } else {
    const support = join(os.homedir(), "Library", "Application Support");
    for (const browser of MAC_BROWSERS)
      fs.rmSync(join(support, browser, "NativeMessagingHosts", `${HOST}.json`), { force: true });
  }
  fs.rmSync(DIR, { recursive: true, force: true });
  console.log("Removed. Also remove the icloud-passwords MCP server from your agents.");
}

// ---------- entry ----------
const [command = process.stdin.isTTY ? "help" : "mcp", ...rest] = process.argv.slice(2);
const flag = (name) => (rest.includes(name) ? rest[rest.indexOf(name) + 1] : undefined);
const positional = rest.filter((arg, i) => !arg.startsWith("--") && !["--username", "--browser"].includes(rest[i - 1]));
const tools = { status: "status", logins: "list_logins", fill: "fill_login", code: "fill_code" };

if (command === "host") runHost();
else if (command === "mcp") runMcp();
else if (command === "install") install();
else if (command === "uninstall") uninstall();
else if (tools[command]) {
  const result = await call(tools[command], {
    url: positional[0],
    username: flag("--username"),
    browser: flag("--browser"),
    submit: rest.includes("--submit"),
  });
  console.log(JSON.stringify(result, null, 2));
  process.exitCode = result.error || result.filled === false ? 1 : 0;
} else
  console.log(`iCloud Passwords+ agent bridge ${VERSION}

  install | uninstall                              register with every Chromium browser
  mcp                                              MCP server over stdio
  status                                           connected browsers and pairing state
  logins [url]                                     saved usernames for the open sign-in page
  fill [url] [--username <name>] [--submit]        fill the saved login into the page
  code [url]                                       fill the saved verification code
  (add --browser <name> when several browsers are open)`);
