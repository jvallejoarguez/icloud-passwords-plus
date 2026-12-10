import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

if (process.platform !== 'darwin') throw Error('The local pairing helper requires macOS and Brave.');
const here = path.dirname(fileURLToPath(import.meta.url));
const support = path.join(os.homedir(), 'Library', 'Application Support');
const app = path.join(support, 'iCloud Passwords+ Pairing Helper.app');
const executable = path.join(app, 'Contents', 'MacOS', 'PairingReader');
const nativeHost = 'com.icloud_passwords_plus.pairing';
const browserDirs = ['Google/Chrome', 'BraveSoftware/Brave-Browser'];
const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'icloud-pairing-build-'));
try {
  const stagedApp = path.join(stage, path.basename(app));
  const stagedExecutable = path.join(stagedApp, 'Contents', 'MacOS', 'PairingReader');
  fs.mkdirSync(path.dirname(stagedExecutable), { recursive: true });
  fs.writeFileSync(path.join(stagedApp, 'Contents', 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>com.icloud-passwords-plus.pairing</string>
<key>CFBundleName</key><string>iCloud Passwords+ Pairing Helper</string>
<key>CFBundleExecutable</key><string>PairingReader</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSUIElement</key><true/>
</dict></plist>`);
  execFileSync('/usr/bin/xcrun', ['swiftc', '-O', path.join(here, 'PairingReader.swift'), '-o', stagedExecutable], { stdio: 'inherit' });
  execFileSync(stagedExecutable, ['--selftest'], { stdio: 'inherit' });
  execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', stagedApp], { stdio: 'inherit' });
  const variants = browserDirs.filter((directory) => fs.existsSync(path.join(support, directory)));
  if (!variants.length) throw Error('No supported native messaging registry found.');
  const manifest = JSON.stringify({
    name: nativeHost, description: 'Optional local pairing for iCloud Passwords+ in Brave',
    path: executable, type: 'stdio', allowed_origins: ['chrome-extension://pejdijmoenmkgeppbflobdenhhabjlaj/'],
  }, null, 2) + '\n';
  if (!fs.existsSync(app)) fs.cpSync(stagedApp, app, { recursive: true, errorOnExist: true, force: false });
  if (!fs.readFileSync(executable).equals(fs.readFileSync(stagedExecutable))) {
    // Do not replace a helper that may already have Accessibility permission.
    throw Error('A different pairing helper is already installed; left it unchanged.');
  }
  for (const directory of variants) {
    const hosts = path.join(support, directory, 'NativeMessagingHosts');
    fs.mkdirSync(hosts, { recursive: true });
    const file = path.join(hosts, `${nativeHost}.json`);
    if (!fs.existsSync(file)) fs.writeFileSync(file, manifest, { flag: 'wx' });
    else if (fs.readFileSync(file, 'utf8') !== manifest) throw Error('Existing native messaging registration left unchanged.');
  }
  console.log('Registered. The helper is invoked only by a click in the pairing popup; macOS permission is still required.');
} finally {
  fs.rmSync(stage, { recursive: true, force: true });
}
