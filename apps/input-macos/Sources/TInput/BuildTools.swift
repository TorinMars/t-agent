import AppKit
import InputMethodKit
import TInputKit
import TInputRime

/// What the build script runs the built app for. Each ends the process.
enum BuildTools {
    static func writeIcon(to file: URL) -> Never {
        let reps = [1, 2].map { scale -> NSBitmapImageRep in
            let size = NSSize(width: 16, height: 16)
            let rep = bitmap(size: size, scale: CGFloat(scale))
            draw(into: rep) { InputMenu.icon("\u{4E2D}", size: size).draw(in: NSRect(origin: .zero, size: size)) }
            return rep
        }
        finish(NSBitmapImageRep.representationOfImageReps(in: reps, using: .tiff, properties: [:]), at: file)
    }

    static func renderCandidates(to file: URL) -> Never {
        let view = CandidateView()
        view.composition = Composition(
            preedit: "jin tian tian qi", cursor: 16,
            candidates: ["\u{4ECA}\u{5929}\u{5929}\u{6C14}", "\u{4ECA}\u{5929}", "\u{91D1}\u{7530}", "\u{4ECA}\u{7530}"].map { Candidate(text: $0) })
        view.frame = NSRect(origin: .zero, size: view.fittingSize)
        let rep = bitmap(size: view.bounds.size, scale: 2)
        view.cacheDisplay(in: view.bounds, to: rep)
        finish(rep.representation(using: .png, properties: [:]), at: file)
    }

    static func renderVoice(to file: URL) -> Never {
        let view = VoiceCapsuleView()
        view.content = .listening(words: "\u{4E0B}\u{5348}\u{4E09}\u{70B9}\u{5F00}\u{4F1A} release notes",
                                  hint: NSLocalizedString("release to insert · Esc cancels", comment: "voice"))
        view.level = 0.7
        view.frame = NSRect(origin: .zero, size: view.fittingSize)
        let rep = bitmap(size: view.bounds.size, scale: 2)
        view.cacheDisplay(in: view.bounds, to: rep)
        finish(rep.representation(using: .png, properties: [:]), at: file)
    }

    /// Both labels of the mode under the cursor, side by side.
    static func renderModeLabel(to file: URL) -> Never {
        let views = [InputMode.chinese, .english].map { mode -> ModeLabelView in
            let view = ModeLabelView()
            view.label = ModeLabel.label(mode)
            view.frame = NSRect(origin: .zero, size: view.fittingSize)
            return view
        }
        let all = NSView(frame: NSRect(x: 0, y: 0, width: views[0].frame.width + views[1].frame.width + 8, height: views[0].frame.height))
        views[1].frame.origin.x = views[0].frame.width + 8
        views.forEach(all.addSubview)
        let rep = bitmap(size: all.bounds.size, scale: 4)
        all.cacheDisplay(in: all.bounds, to: rep)
        finish(rep.representation(using: .png, properties: [:]), at: file)
    }

    static func renderUpdateNotice(to file: URL) -> Never {
        let view = UpdateNoticeView(content: .offer(["Code", "Notes", "Safari", "Terminal"]), pressed: { _ in })
        let rep = bitmap(size: view.bounds.size, scale: 2)
        view.cacheDisplay(in: view.bounds, to: rep)
        finish(rep.representation(using: .png, properties: [:]), at: file)
    }

    /// librime from the bundle's Frameworks, its plugins and the bundled data.
    static func selfCheck(userData: URL) -> Never {
        // macOS creates the controller by the name in Info.plist.
        let controller = Bundle.main.object(forInfoDictionaryKey: "InputMethodServerControllerClass") as? String
        guard controller.flatMap(NSClassFromString) is IMKInputController.Type else {
            print("self-check FAILED: no controller class \(controller ?? "-")")
            exit(1)
        }
        do {
            try RimeLibrary.installPatches(from: AppContext.patches, into: userData)
            let rime = try RimeLibrary(sharedData: AppContext.sharedData, userData: userData)
            rime.startDeployment()
            rime.waitForDeployment()
            // The fixed test string is Chinese; a new T-Input starts in English.
            let modes = ModeState()
            modes.set(.chinese)
            let handler = KeyHandler(engine: rime.makeSession(), modes: modes)
            func type(_ text: String) -> KeyResult {
                var result = KeyResult()
                for character in text {
                    let code = character == " " ? 49 : 0
                    result = handler.handle(KeyInput(kind: .keyDown, keyCode: code, characters: String(character)), secure: false)
                }
                return result
            }
            let composed = type("nihao").composition
            let committed = type(" ").commit
            let date = type("rq").composition?.candidates.first?.text ?? ""
            _ = handler.commitRaw()
            rime.shutdown()
            let ok = composed?.candidates.first?.text == "\u{4F60}\u{597D}" && committed == "\u{4F60}\u{597D}" && date.hasPrefix("20")
            print("self-check \(ok ? "ok" : "FAILED"): librime \(rime.version), nihao gives \(committed ?? "-"), rq gives \(date)")
            exit(ok ? 0 : 1)
        } catch {
            print("self-check FAILED: \(error.localizedDescription)")
            exit(1)
        }
    }

    private static func bitmap(size: NSSize, scale: CGFloat) -> NSBitmapImageRep {
        let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: Int(size.width * scale), pixelsHigh: Int(size.height * scale),
                                   bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
                                   colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        rep.size = size
        return rep
    }

    private static func draw(into rep: NSBitmapImageRep, _ drawing: () -> Void) {
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        drawing()
        NSGraphicsContext.restoreGraphicsState()
    }

    private static func finish(_ data: Data?, at file: URL) -> Never {
        do {
            try data!.write(to: file)
            exit(0)
        } catch {
            print(error.localizedDescription)
            exit(1)
        }
    }
}
