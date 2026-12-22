// tagent-clipboard: the Mac clipboard of a T-Agent engine ("The Mac helper" in docs/design/shared-clipboard.md).
// Usage: tagent-clipboard <temp folder>. It reports changes of the pasteboard as JSON lines on stdout and writes what `set` lines on stdin say.
// It ends when stdin closes. TA_CLIPBOARD_PASTEBOARD=<name> uses a named pasteboard instead of the system one (hand checks).
import AppKit
import Foundation

let maxTextBytes = 1024 * 1024
let maxImageBytes = 10 * 1024 * 1024
let tempDir = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : NSTemporaryDirectory()
let pasteboard: NSPasteboard = {
    if let name = ProcessInfo.processInfo.environment["TA_CLIPBOARD_PASTEBOARD"], !name.isEmpty {
        return NSPasteboard(name: NSPasteboard.Name(name))
    }
    return NSPasteboard.general
}()
var lastCount = pasteboard.changeCount
var serial = 0

func send(_ message: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: message), var line = String(data: data, encoding: .utf8) else { return }
    line += "\n"
    FileHandle.standardOutput.write(line.data(using: .utf8)!)
}

func denied() -> Bool {
    if #available(macOS 15.4, *) { return pasteboard.accessBehavior == .alwaysDeny }
    return false
}

func saveImage(_ data: Data, _ mime: String) {
    if data.isEmpty || data.count > maxImageBytes { return }
    serial += 1
    let path = (tempDir as NSString).appendingPathComponent("copy-\(ProcessInfo.processInfo.processIdentifier)-\(serial)")
    guard FileManager.default.createFile(atPath: path, contents: data, attributes: [.posixPermissions: 0o600]) else { return }
    send(["event": "change", "kind": "image", "mime": mime, "path": path])
}

func readChange() {
    if denied() { send(["event": "denied"]); return }
    let types = pasteboard.types ?? []
    // Files copied in Finder carry a name and an icon: neither is shared.
    if types.contains(.fileURL) { return }
    if let png = pasteboard.data(forType: .png) { saveImage(png, "image/png"); return }
    if let jpeg = pasteboard.data(forType: NSPasteboard.PasteboardType("public.jpeg")) { saveImage(jpeg, "image/jpeg"); return }
    if let text = pasteboard.string(forType: .string), !text.isEmpty {
        if text.utf8.count <= maxTextBytes { send(["event": "change", "kind": "text", "text": text]) }
        return
    }
    if let tiff = pasteboard.data(forType: .tiff), let image = NSBitmapImageRep(data: tiff), let png = image.representation(using: .png, properties: [:]) {
        saveImage(png, "image/png")
    }
}

func write(_ command: [String: Any]) {
    guard command["cmd"] as? String == "set", let kind = command["kind"] as? String else { return }
    var ok = false
    if kind == "text", let text = command["text"] as? String {
        pasteboard.clearContents()
        ok = pasteboard.setString(text, forType: .string)
    } else if kind == "image", let path = command["path"] as? String, let data = FileManager.default.contents(atPath: path) {
        let mime = command["mime"] as? String ?? "image/png"
        let type: NSPasteboard.PasteboardType = mime == "image/jpeg" ? NSPasteboard.PasteboardType("public.jpeg") : (mime == "image/tiff" ? .tiff : .png)
        pasteboard.clearContents()
        ok = pasteboard.setData(data, forType: type)
    }
    // The change this write made is not reported.
    lastCount = pasteboard.changeCount
    send(["event": "set", "ok": ok])
}

DispatchQueue.global().async {
    while let line = readLine(strippingNewline: true) {
        guard let data = line.data(using: .utf8), let command = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { continue }
        DispatchQueue.main.async { write(command) }
    }
    exit(0)
}

Timer.scheduledTimer(withTimeInterval: 0.5, repeats: true) { _ in
    let count = pasteboard.changeCount
    if count != lastCount {
        lastCount = count
        autoreleasepool { readChange() }
    }
}
send(["event": "ready"])
if denied() { send(["event": "denied"]) }
RunLoop.main.run()
