// T-Attention desktop widget: the bubble at the line with what another device copied. See main.swift for the overview and the build.
import AppKit
import ImageIO

// MARK: - The clipboard bubble
//
// The twin of the Android app's bubble (core/ClipBubble.kt; "The bubble at the Mac's edge line" in docs/design/shared-clipboard.md). T-Agent writes
// another device's copy to this Mac's clipboard and answers the request this window holds open (GET /clips, only while the tick says `clips.active`), so
// the pill shows at once. It is a panel of its own of exactly the pill's size, which never takes the keyboard: the line's window may let clicks through,
// this one takes them. A click has T-Agent write the entry again and pastes it into the focused field (ClipPaste.swift).

enum ClipMetrics {
    static let height: CGFloat = 32
    static let maxWidth: CGFloat = 240
    static let gap: CGFloat = 4  // between the line's box and the pill
    static let side: CGFloat = 10
    static let icon: CGFloat = 16
    static let thumbnail: CGFloat = 24
    static let close: CGFloat = 18
    static let edgeAlpha: CGFloat = 0.25  // the light edge, in the line's light colour
    static let show: TimeInterval = 6
    static let feedback: TimeInterval = 1
    static let appear: TimeInterval = 0.15
    static let leave: TimeInterval = 0.1
    static let slide: CGFloat = 8
    static let swipe: CGFloat = 24
    static let fresh: TimeInterval = 5  // an older arrival (the Mac slept meanwhile) shows nothing
    static let wait = 10  // seconds T-Agent holds the request
}

struct ClipArrival: Equatable {
    var id: String
    var kind: String  // text or image
    var preview: String
    var device: String
    var image: String?  // the picture's file on this Mac
    var age: TimeInterval = 0
}

/// The answer of GET /clips.
struct ClipAnswer: Equatable {
    var seq: Int
    var active: Bool
    var clip: ClipArrival?
    var askAccessibility = false
}

func decodeClips(_ data: Data) -> ClipAnswer? {
    guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let seq = looseNumber(object["seq"]), seq >= 0, seq < 1e15 else { return nil }
    var clip: ClipArrival?
    if let entry = object["clip"] as? [String: Any], let id = entry["id"] as? String, !id.isEmpty, let kind = entry["kind"] as? String {
        clip = ClipArrival(id: id, kind: kind, preview: (entry["preview"] as? String ?? "").oneLine, device: (entry["device"] as? String ?? "").oneLine,
                           image: entry["image"] as? String, age: (looseNumber(entry["age_ms"]) ?? 0) / 1000)
    }
    return ClipAnswer(seq: Int(seq), active: jsonBool(object["active"]) ?? false, clip: clip, askAccessibility: jsonBool(object["accessibility"]) ?? false)
}

/// Everything "show or not" looks at when an entry arrives.
struct ClipConditions {
    var lineShown = true
    var switchOn = true
    var away = false  // the screen is locked or asleep, or another user's session is in front
    var panelOpen = false
    var clip: ClipArrival
}

func clipShows(_ c: ClipConditions) -> Bool {
    c.lineShown && c.switchOn && !c.away && !c.panelOpen && c.clip.age < ClipMetrics.fresh
        && (c.clip.kind == "image" || (c.clip.kind == "text" && !c.clip.preview.isEmpty))
}

/// The time the pill has left; it stands still while the pointer is over it.
struct ClipClock: Equatable {
    var left = ClipMetrics.show
    var since: Date?

    func remaining(_ now: Date) -> TimeInterval { since.map { max(0, left - now.timeIntervalSince($0)) } ?? left }
    func held(_ now: Date) -> ClipClock { ClipClock(left: remaining(now), since: nil) }
    func released(_ now: Date) -> ClipClock { since == nil ? ClipClock(left: left, since: now) : self }
}

/// A sideways move that takes the pill away.
func clipSwiped(_ dx: CGFloat, _ dy: CGFloat) -> Bool { abs(dx) >= ClipMetrics.swipe && abs(dx) > abs(dy) }

/// Beside the line on the screen side, centred on its height, inside the usable area, and under `avoid` (the notice bubble) or above it.
func clipFrame(size: NSSize, edge: LineEdge, line: NSRect, visible: NSRect, avoid: NSRect? = nil) -> NSRect {
    let wanted = edge == .left ? line.maxX + ClipMetrics.gap : line.minX - ClipMetrics.gap - size.width
    let x = max(visible.minX, min(wanted, visible.maxX - size.width))
    var out = NSRect(x: x, y: max(visible.minY, min((line.midY - size.height / 2).rounded(), visible.maxY - size.height)), width: size.width, height: size.height)
    if let avoid = avoid, avoid.insetBy(dx: 0, dy: -ClipMetrics.gap).intersects(out) {
        let under = avoid.minY - panelGap - size.height
        out.origin.y = under >= visible.minY ? under : avoid.maxY + panelGap
    }
    return out
}

enum ClipOutcome: Equatable {
    case pasted, copied, failed

    var label: String {
        switch self {
        case .pasted: return L("Pasted")
        case .copied: return L("Copied")
        case .failed: return L("Could not copy")
        }
    }
}

/// What a click ended as. "Pasted" only when the permission was there, a field was found and it was seen to change.
func clipOutcome(copied: Bool, trusted: Bool, fieldFound: Bool, pasteSeen: Bool) -> ClipOutcome {
    guard copied else { return .failed }
    return trusted && fieldFound && pasteSeen ? .pasted : .copied
}

/// The permission is explained once by itself: after the first click that could not paste for want of it.
func clipExplainsPermission(copied: Bool, trusted: Bool, explained: Bool) -> Bool { copied && !trusted && !explained }

let clipPermissionNotice = "clip_permission"  // the kind of the window's own notice about it
let clipExplainedKey = "clip_permission_explained"

/// A small picture of the file, read off the main thread; nil when it cannot be read.
func loadClipThumbnail(_ path: String, _ done: @escaping (NSImage?) -> Void) {
    DispatchQueue.global(qos: .userInitiated).async {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceThumbnailMaxPixelSize: ClipMetrics.thumbnail * 4]
        let made = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil)
            .flatMap { CGImageSourceCreateThumbnailAtIndex($0, 0, options as CFDictionary) }
        DispatchQueue.main.async { done(made.map { NSImage(cgImage: $0, size: .zero) }) }
    }
}

// MARK: The pill

/// The light edge over the pill's material.
private final class ClipEdgeView: NSView {
    override func draw(_ dirtyRect: NSRect) {
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: bounds.height / 2 - 0.5, yRadius: bounds.height / 2 - 0.5)
        lineLight.withAlphaComponent(ClipMetrics.edgeAlpha).setStroke()
        path.stroke()
    }
}

/// The picture of the entry, filling its small square.
private final class ClipThumbnailView: NSView {
    var image: NSImage? { didSet { needsDisplay = true } }

    override func draw(_ dirtyRect: NSRect) {
        guard let image = image, image.size.width > 0, image.size.height > 0 else { return }
        NSBezierPath(roundedRect: bounds, xRadius: 4, yRadius: 4).addClip()
        let scale = max(bounds.width / image.size.width, bounds.height / image.size.height)
        let size = NSSize(width: image.size.width * scale, height: image.size.height * scale)
        image.draw(in: NSRect(x: (bounds.width - size.width) / 2, y: (bounds.height - size.height) / 2, width: size.width, height: size.height))
    }
}

final class ClipPillView: NSView {
    let clip: ClipArrival
    let label = NSTextField(labelWithString: "")
    let closeButton = BubbleCloseButton()
    private let icon = NSImageView()
    private let thumbnail = ClipThumbnailView()
    private(set) var outcome: ClipOutcome?
    var onClick: () -> Void = {}
    var onClose: () -> Void = {}
    var onHover: (Bool) -> Void = { _ in }
    private var press: NSPoint?
    private var scrolled = NSSize.zero

    init(_ clip: ClipArrival) {
        self.clip = clip
        super.init(frame: NSRect(x: 0, y: 0, width: ClipMetrics.maxWidth, height: ClipMetrics.height))
        appearance = NSAppearance(named: .darkAqua)  // dark in both appearances, like the line's own dark parts and the Android pill
        let background = makeBackground(radius: ClipMetrics.height / 2)
        background.frame = bounds
        let edge = ClipEdgeView(frame: bounds)
        edge.autoresizingMask = [.width, .height]
        icon.contentTintColor = .labelColor
        icon.imageScaling = .scaleProportionallyDown
        label.font = .systemFont(ofSize: 12)
        label.textColor = .labelColor
        label.lineBreakMode = .byTruncatingTail
        label.maximumNumberOfLines = 1
        closeButton.translatesAutoresizingMaskIntoConstraints = true
        closeButton.target = self
        closeButton.action = #selector(closePressed)
        [background, edge, icon, thumbnail, label, closeButton].forEach(addSubview)
        addTrackingArea(NSTrackingArea(rect: .zero, options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect], owner: self, userInfo: nil))
        icon.image = symbolImage("doc.on.clipboard", pointSize: 13)
        label.stringValue = clip.kind == "image" ? L("Picture") : clip.preview
        setAccessibilityElement(true)
        setAccessibilityRole(.button)
        setAccessibilityLabel(L("Copied on {1}: {2}. Click to paste or copy.", clip.device, label.stringValue))
        arrange()
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    var showsThumbnail: Bool { thumbnail.image != nil && outcome == nil }

    func show(thumbnail image: NSImage) {
        thumbnail.image = image
        arrange()
    }

    /// The answer to the click, in place of the entry.
    func show(_ result: ClipOutcome) {
        outcome = result
        icon.image = symbolImage(result == .failed ? "exclamationmark.triangle" : "checkmark", pointSize: 13)
        label.stringValue = result.label
        setAccessibilityLabel(result.label)
        arrange()
    }

    private func arrange() {
        let lead = showsThumbnail ? ClipMetrics.thumbnail : ClipMetrics.icon
        let left = showsThumbnail ? ClipMetrics.side - 4 : ClipMetrics.side
        let tail = outcome == nil ? 4 + ClipMetrics.close + 7 : ClipMetrics.side + 2
        let text = ceil(label.cell?.cellSize.width ?? 0)
        let width = min(ClipMetrics.maxWidth, left + lead + 8 + text + tail)
        setFrameSize(NSSize(width: width, height: ClipMetrics.height))
        let slot = NSRect(x: left, y: (ClipMetrics.height - lead) / 2, width: lead, height: lead)
        icon.frame = slot
        thumbnail.frame = slot
        icon.isHidden = showsThumbnail
        thumbnail.isHidden = !showsThumbnail
        let height = ceil(label.cell?.cellSize.height ?? 15)
        label.frame = NSRect(x: slot.maxX + 8, y: ((ClipMetrics.height - height) / 2).rounded(), width: width - slot.maxX - 8 - tail, height: height)
        closeButton.isHidden = outcome != nil
        closeButton.frame = NSRect(x: width - 7 - ClipMetrics.close, y: (ClipMetrics.height - ClipMetrics.close) / 2, width: ClipMetrics.close, height: ClipMetrics.close)
    }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? {
        guard frame.contains(point) else { return nil }
        return !closeButton.isHidden && closeButton.frame.contains(convert(point, from: superview)) ? closeButton : self
    }

    override func mouseEntered(with event: NSEvent) { onHover(true) }
    override func mouseExited(with event: NSEvent) { onHover(false) }
    override func resetCursorRects() { addCursorRect(bounds, cursor: .pointingHand) }

    override func mouseDown(with event: NSEvent) { press = event.locationInWindow }

    override func mouseDragged(with event: NSEvent) {
        guard let from = press, clipSwiped(event.locationInWindow.x - from.x, event.locationInWindow.y - from.y) else { return }
        press = nil
        onClose()
    }

    override func mouseUp(with event: NSEvent) {
        guard press != nil else { return }
        press = nil
        if bounds.contains(convert(event.locationInWindow, from: nil)) { onClick() }
    }

    /// Two fingers sideways on a trackpad.
    override func scrollWheel(with event: NSEvent) {
        guard event.momentumPhase.isEmpty else { return }
        if event.phase.contains(.began) { scrolled = .zero }
        scrolled.width += event.scrollingDeltaX
        scrolled.height += event.scrollingDeltaY
        if clipSwiped(scrolled.width, scrolled.height) {
            scrolled = .zero
            onClose()
        }
    }

    override func accessibilityPerformPress() -> Bool {
        onClick()
        return true
    }

    @objc private func closePressed() { onClose() }
}

// MARK: On the controller

/// The state of the bubble (stored properties cannot live in the extension).
final class ClipState {
    let panel = makePanel(size: NSSize(width: ClipMetrics.maxWidth, height: ClipMetrics.height))
    /// The Accessibility side; nil offscreen, where --self-test hands in its own.
    var paster: ClipPaster?
    var loadThumbnail: (String, @escaping (NSImage?) -> Void) -> Void = loadClipThumbnail

    var active = false  // T-Agent says that entries may come
    var seq: Int?  // nil: the next request asks only where to go on from
    var inFlight = false
    var generation = 0  // a request of an earlier one is not listened to
    var away = Set<String>()  // why nobody sees the screen

    var view: ClipPillView?
    var shown = 0  // goes up with each bubble and each end of one, so that a late answer finds out
    var clock = ClipClock()
    var hovered = false
    var clicked = false
    var timer: Timer?
    var explained = false  // the notice about the permission was shown since the window started (kept with clipExplainedKey)
}

extension WidgetAPI {
    func clipsRequest(after: Int?) -> URLRequest {
        var request = self.request("GET", "/api/attention/widget/clips" + (after.map { "?after=\($0)&wait=\(ClipMetrics.wait)" } ?? ""))
        request.timeoutInterval = TimeInterval(ClipMetrics.wait) + 4
        return request
    }

    func clipCopyRequest(_ id: String) -> URLRequest {
        request("POST", "/api/attention/widget/clips/" + WidgetAPI.encodeKey(id) + "/copy", body: [:])
    }
}

extension WidgetController {
    /// At the start, on screen only: the paster, and when nobody sees the screen.
    func startClips() {
        guard !options.offscreen else { return }
        clips.paster = SystemClipPaster()
        func watch(_ center: NotificationCenter, _ reason: String, _ away: String, _ back: String) {
            center.addObserver(forName: NSNotification.Name(away), object: nil, queue: .main) { [weak self] _ in self?.setClipsAway(reason, true) }
            center.addObserver(forName: NSNotification.Name(back), object: nil, queue: .main) { [weak self] _ in self?.setClipsAway(reason, false) }
        }
        watch(DistributedNotificationCenter.default(), "locked", "com.apple.screenIsLocked", "com.apple.screenIsUnlocked")
        let workspace = NSWorkspace.shared.notificationCenter
        watch(workspace, "display", NSWorkspace.screensDidSleepNotification.rawValue, NSWorkspace.screensDidWakeNotification.rawValue)
        watch(workspace, "asleep", NSWorkspace.willSleepNotification.rawValue, NSWorkspace.didWakeNotification.rawValue)
        watch(workspace, "session", NSWorkspace.sessionDidResignActiveNotification.rawValue, NSWorkspace.sessionDidBecomeActiveNotification.rawValue)
        let session = CGSessionCopyCurrentDictionary() as? [String: Any]
        if session?["CGSSessionScreenIsLocked"] as? Bool == true { setClipsAway("locked", true) }
    }

    /// What arrives while the screen is locked or asleep is not shown later: afterwards the window asks anew where to go on from.
    func setClipsAway(_ reason: String, _ away: Bool) {
        if away { clips.away.insert(reason) } else { clips.away.remove(reason) }
        clips.generation += 1
        clips.inFlight = false
        clips.seq = nil
        if away {
            closeClip(animated: false)
            closeClipHistory()
        } else {
            pollClips()
        }
    }

    /// Every tick says whether entries may come.
    func setClipsActive(_ active: Bool) {
        clips.active = active
        pollClips()
    }

    func pollClips() {
        guard clips.active, partD.prefs.clipBubble, clips.away.isEmpty, !clips.inFlight else { return }
        let generation = clips.generation
        let after = clips.seq
        let asked = now()
        clips.inFlight = true
        perform(api.clipsRequest(after: after)) { [weak self] data, code, _ in
            guard let self = self, generation == self.clips.generation else { return }
            self.clips.inFlight = false
            guard (200..<300).contains(code), let answer = data.flatMap(decodeClips) else {
                self.clips.active = false  // the next tick starts it again
                return
            }
            self.clips.seq = answer.seq
            self.clips.active = answer.active
            if answer.askAccessibility { self.clips.paster?.askPermission() }
            if let clip = answer.clip { self.clipArrived(clip) }
            // An answer that should have been held and was not: slower, never a tight loop.
            if after != nil, answer.seq == after, self.now().timeIntervalSince(asked) < 1 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.pollClips() }
            } else {
                self.pollClips()
            }
        }
    }

    func clipArrived(_ clip: ClipArrival) {
        let conditions = ClipConditions(lineShown: options.offscreen || widget.isVisible, switchOn: partD.prefs.clipBubble, away: !clips.away.isEmpty,
                                        panelOpen: detailShown, clip: clip)
        guard clipShows(conditions) else { return }
        clips.shown += 1
        let shown = clips.shown
        noteActivity()
        let view = ClipPillView(clip)
        view.onClick = { [weak self] in self?.clipClicked() }
        view.onClose = { [weak self] in self?.closeClip(animated: false) }
        view.onHover = { [weak self] inside in self?.clipHovered(inside) }
        clips.view = view
        clips.hovered = false
        clips.clicked = false
        clips.clock = ClipClock().released(now())
        let frame = clipPlace(view.frame.size)  // before the panel gives the view its own last size
        clips.panel.contentView = view
        let animated = !options.offscreen && !reduceMotion()
        clips.panel.setFrame(animated ? frame.offsetBy(dx: lineView.edge == .left ? -ClipMetrics.slide : ClipMetrics.slide, dy: 0) : frame,
                             display: !options.offscreen)
        clips.panel.alphaValue = animated ? 0 : 1
        orderFront(clips.panel)
        if animated {
            NSAnimationContext.runAnimationGroup { context in
                context.duration = ClipMetrics.appear
                context.timingFunction = CAMediaTimingFunction(name: .easeOut)
                clips.panel.animator().setFrame(frame, display: true)
                clips.panel.animator().alphaValue = 1
            }
        }
        if !options.offscreen { clips.panel.invalidateShadow() }
        startClipTimer()
        announce(view.accessibilityLabel() ?? "")
        if clip.kind == "image", let path = clip.image {
            clips.loadThumbnail(path) { [weak self] image in
                guard let self = self, let image = image, shown == self.clips.shown, self.clips.view === view else { return }
                view.show(thumbnail: image)
                self.positionClip()
            }
        }
    }

    private func clipPlace(_ size: NSSize) -> NSRect {
        clipFrame(size: size, edge: lineView.edge, line: widget.frame, visible: lineVisibleFrame(), avoid: bubbleView == nil ? nil : bubble.frame)
    }

    /// The pill follows the line, and makes room for the notice bubble.
    func positionClip() {
        guard let view = clips.view else { return }
        clips.panel.setFrame(clipPlace(view.frame.size), display: !options.offscreen)
        if !options.offscreen { clips.panel.invalidateShadow() }
    }

    private func clipHovered(_ inside: Bool) {
        clips.hovered = inside
        guard !clips.clicked else { return }
        clips.clock = inside ? clips.clock.held(now()) : clips.clock.released(now())
        startClipTimer()
    }

    private func startClipTimer() {
        clips.timer?.invalidate()
        clips.timer = nil
        guard clips.view != nil, clips.clock.since != nil else { return }
        let timer = Timer(timeInterval: clips.clock.remaining(now()), repeats: false) { [weak self] _ in self?.closeClip(animated: true) }
        RunLoop.main.add(timer, forMode: .common)
        clips.timer = timer
    }

    /// Writes the entry again, then pastes it when a field has the caret. The pill stays until the answer is on it.
    func clipClicked() {
        guard let view = clips.view, !clips.clicked else { return }
        clips.clicked = true
        clips.timer?.invalidate()
        clips.timer = nil
        let shown = clips.shown
        perform(api.clipCopyRequest(view.clip.id)) { [weak self] _, code, _ in
            guard let self = self, shown == self.clips.shown else { return }  // closed meanwhile: nothing is typed
            let copied = (200..<300).contains(code)
            let trusted = self.clips.paster?.trusted ?? false
            func finish(field: Bool, seen: Bool) {
                self.showClipOutcome(clipOutcome(copied: copied, trusted: trusted, fieldFound: field, pasteSeen: seen), shown)
            }
            guard copied, trusted, let paster = self.clips.paster else {
                finish(field: false, seen: false)
                self.explainClipPermission(copied: copied, trusted: trusted)
                return
            }
            paster.findField { [weak self] field in
                guard let self = self, shown == self.clips.shown else { return }
                guard let field = field else { return finish(field: false, seen: false) }
                paster.paste(into: field) { seen in finish(field: true, seen: seen) }
            }
        }
    }

    private func showClipOutcome(_ outcome: ClipOutcome, _ shown: Int) {
        guard shown == clips.shown, let view = clips.view else { return }
        view.show(outcome)
        positionClip()
        announce(outcome.label)
        clips.clock = ClipClock(left: ClipMetrics.feedback, since: now())
        startClipTimer()
    }

    private func explainClipPermission(copied: Bool, trusted: Bool) {
        guard clipExplainsPermission(copied: copied, trusted: trusted,
                                      explained: clips.explained || placeStore.object(forKey: clipExplainedKey) as? Bool ?? false) else { return }
        clips.explained = true
        if options.persistPosition { placeStore.set(true, forKey: clipExplainedKey) }
        enqueue([WidgetNotice(kind: clipPermissionNotice, title: L("Paste into the focused field"),
                              text: L("Typing into the field needs the Accessibility permission for t-attention-widget."), seconds: 20)])
    }

    func closeClip(animated: Bool) {
        clips.timer?.invalidate()
        clips.timer = nil
        guard clips.view != nil else { return }
        clips.view = nil
        clips.shown += 1
        let shown = clips.shown
        let panel = clips.panel
        guard animated, !options.offscreen, !reduceMotion() else {
            panel.orderOut(nil)
            panel.contentView = nil
            return
        }
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = ClipMetrics.leave
            panel.animator().alphaValue = 0
        }, completionHandler: { [weak self] in
            guard let self = self, shown == self.clips.shown else { return }  // the next one is up already
            panel.orderOut(nil)
            panel.contentView = nil
        })
    }
}
