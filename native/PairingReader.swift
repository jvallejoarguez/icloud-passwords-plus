import AppKit
import ApplicationServices
import Foundation

// Keep this helper off the agent bridge. Chromium is the only supported caller.
private let origin = "chrome-extension://pejdijmoenmkgeppbflobdenhhabjlaj/"
private let helper = "PasswordManagerBrowserExtensionHelper"
private let suffix = "/Library/CoreServices/\(helper).app/Contents/MacOS/\(helper)"
private let trustedPaths = Set(["/System" + suffix, "/System/Cryptexes/App/System" + suffix])

func uniqueCode(_ labels: [String]) -> String? {
    var values = Set<String>()
    var digits = ""
    func flush() {
        if digits.count == 6 { values.insert(digits) }
        digits = ""
    }
    for raw in labels {
        let s = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.range(of: #"^[0-9]$"#, options: .regularExpression) != nil { digits += s; continue }
        flush()
        if s.range(of: #"^(?:[0-9]{6}|[0-9]{3}[\s\u00a0\u202f-][0-9]{3}|[0-9](?:[\s\u00a0\u202f-][0-9]){5})$"#, options: .regularExpression) != nil {
            values.insert(String(s.filter { $0.isASCII && $0.isNumber }))
        }
    }
    flush()
    return values.count == 1 ? values.first : nil
}

func helperPID() -> pid_t? {
    // Resolve Apple’s exact executable, never an app that merely claims a matching name.
    let proc = Process(), stream = Pipe()
    proc.executableURL = URL(fileURLWithPath: "/bin/ps")
    proc.arguments = ["-axo", "pid=,comm="]
    proc.standardOutput = stream
    proc.standardError = FileHandle.nullDevice
    do { try proc.run() } catch { return nil }
    let data = stream.fileHandleForReading.readDataToEndOfFile()
    proc.waitUntilExit()
    let pids = (String(data: data, encoding: .utf8) ?? "").split(separator: "\n").compactMap { line -> pid_t? in
        let fields = line.split(maxSplits: 1, whereSeparator: \.isWhitespace)
        guard fields.count == 2, trustedPaths.contains(String(fields[1])) else { return nil }
        return pid_t(fields[0])
    }
    return pids.count == 1 ? pids.first : nil
}

func ax<T>(_ e: AXUIElement, _ key: String) -> T? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(e, key as CFString, &value) == .success ? value as? T : nil
}

func readCode() -> String? {
    guard let pid = helperPID() else { return nil }
    let app = AXUIElementCreateApplication(pid)
    AXUIElementSetMessagingTimeout(app, 0.4)
    let windows: [AXUIElement] = ax(app, kAXWindowsAttribute) ?? []
    let visible = windows.filter { (ax($0, kAXMinimizedAttribute) as Bool?) != true }
    // Multiple prompts can refer to different handshakes; let the user choose manually.
    guard visible.count == 1, let window = visible.first else { return nil }
    var left = 96
    func labels(_ e: AXUIElement, depth: Int) -> [String] {
        guard depth < 8, left > 0 else { return [] }
        left -= 1
        let role: String = ax(e, kAXRoleAttribute) ?? ""
        if role == kAXStaticTextRole {
            if let value: String = ax(e, kAXValueAttribute) { return [value] }
            if let title: String = ax(e, kAXTitleAttribute) { return [title] }
            return []
        }
        let children: [AXUIElement] = ax(e, kAXChildrenAttribute) ?? []
        return children.prefix(32).flatMap { labels($0, depth: depth + 1) }
    }
    return uniqueCode(labels(window, depth: 0))
}

func send(_ response: [String: String]) {
    guard let data = try? JSONSerialization.data(withJSONObject: response) else { return }
    var length = UInt32(data.count).littleEndian
    withUnsafeBytes(of: &length) { FileHandle.standardOutput.write(Data($0)) }
    FileHandle.standardOutput.write(data)
}

if CommandLine.arguments == [CommandLine.arguments[0], "--selftest"] {
    precondition(uniqueCode(["Enter the code", "048 123"]) == "048123")
    precondition(uniqueCode(["0", "4", "8", "1", "2", "3"]) == "048123")
    precondition(uniqueCode(["111111", "222222"]) == nil)
    precondition(uniqueCode(["version 111111", "1234567"]) == nil)
    precondition(uniqueCode(["111 111", "111111"]) == "111111")
    print("Pairing parser: OK (synthetic labels only)")
    exit(0)
}

guard CommandLine.arguments.dropFirst().first == origin,
      NSRunningApplication(processIdentifier: getppid())?.bundleIdentifier == "com.brave.Browser" else { exit(0) }
let input = FileHandle.standardInput
let header = input.readData(ofLength: 4)
guard header.count == 4 else { exit(0) }
let n = header.enumerated().reduce(0) { $0 | (Int($1.element) << (8 * $1.offset)) }
guard n > 0, n <= 256,
      let message = try? JSONSerialization.jsonObject(with: input.readData(ofLength: n)) as? [String: String],
      message == ["action": "readPairingCode"] else { send(["status": "invalidRequest"]); exit(0) }
guard AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) else {
    send(["status": "permissionRequired"])
    exit(0)
}
if let code = readCode() { send(["status": "ok", "code": code]) }
else { send(["status": "noUniqueCode"]) }
