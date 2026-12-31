// T-Agent.app: the shortcuts of the screenshot tools: the presets of the global hot keys (Carbon RegisterEventHotKey, which needs
// no Accessibility permission), the rule that leaves F1 / F3 to Snipaste, and what a key does in the capture overlay. The decisions
// are pure and covered by --self-test; the registrar that calls Carbon is never run there. See main.swift.
import AppKit
import Carbon

// MARK: - Presets

enum SnipHotKeyAction: UInt32, CaseIterable {
    case capture = 1, pin = 2, togglePins = 3
}

struct SnipHotKey: Equatable {
    var action: SnipHotKeyAction
    var keyCode: UInt32
    var modifiers: NSEvent.ModifierFlags
    var label: String
    /// The character NSMenuItem shows for the key.
    var menuKey: String
}

enum SnipPreset: String, CaseIterable {
    /// `standard` is the default set.
    case standard, function, controlCommand, optionCommand

    var title: String {
        switch self {
        case .standard: return "Option+A / F3"
        case .function: return "F1 / F3"
        case .controlCommand: return "Ctrl+Cmd+A / Ctrl+Cmd+P"
        case .optionCommand: return "Option+Cmd+1 / Option+Cmd+2"
        }
    }

    /// Capture, pin, and hide or show the pins (the pin key with Shift).
    var keys: [SnipHotKey] {
        func functionKey(_ code: Int) -> String { String(Character(UnicodeScalar(code)!)) }
        switch self {
        case .standard:
            return [SnipHotKey(action: .capture, keyCode: UInt32(kVK_ANSI_A), modifiers: [.option], label: "Option+A", menuKey: "a"),
                    SnipHotKey(action: .pin, keyCode: UInt32(kVK_F3), modifiers: [], label: "F3", menuKey: functionKey(NSF3FunctionKey)),
                    SnipHotKey(action: .togglePins, keyCode: UInt32(kVK_F3), modifiers: [.shift], label: "Shift+F3", menuKey: functionKey(NSF3FunctionKey))]
        case .function:
            return [SnipHotKey(action: .capture, keyCode: UInt32(kVK_F1), modifiers: [], label: "F1", menuKey: functionKey(NSF1FunctionKey)),
                    SnipHotKey(action: .pin, keyCode: UInt32(kVK_F3), modifiers: [], label: "F3", menuKey: functionKey(NSF3FunctionKey)),
                    SnipHotKey(action: .togglePins, keyCode: UInt32(kVK_F3), modifiers: [.shift], label: "Shift+F3", menuKey: functionKey(NSF3FunctionKey))]
        case .controlCommand:
            return [SnipHotKey(action: .capture, keyCode: UInt32(kVK_ANSI_A), modifiers: [.control, .command], label: "Ctrl+Cmd+A", menuKey: "a"),
                    SnipHotKey(action: .pin, keyCode: UInt32(kVK_ANSI_P), modifiers: [.control, .command], label: "Ctrl+Cmd+P", menuKey: "p"),
                    SnipHotKey(action: .togglePins, keyCode: UInt32(kVK_ANSI_P), modifiers: [.control, .command, .shift], label: "Shift+Ctrl+Cmd+P", menuKey: "p")]
        case .optionCommand:
            return [SnipHotKey(action: .capture, keyCode: UInt32(kVK_ANSI_1), modifiers: [.option, .command], label: "Option+Cmd+1", menuKey: "1"),
                    SnipHotKey(action: .pin, keyCode: UInt32(kVK_ANSI_2), modifiers: [.option, .command], label: "Option+Cmd+2", menuKey: "2"),
                    SnipHotKey(action: .togglePins, keyCode: UInt32(kVK_ANSI_2), modifiers: [.option, .command, .shift], label: "Shift+Option+Cmd+2", menuKey: "2")]
        }
    }
}

/// Whether a running app is Snipaste (its bundle id contains "snipaste" in any case).
func snipasteRunning(_ bundleIds: [String]) -> Bool {
    bundleIds.contains { $0.lowercased().contains("snipaste") }
}

/// Whether Snipaste takes this key: F1 or F3 alone or with Shift.
func snipSnipasteHolds(_ key: SnipHotKey) -> Bool {
    (key.keyCode == UInt32(kVK_F1) || key.keyCode == UInt32(kVK_F3)) && key.modifiers.subtracting(.shift).isEmpty
}

/// The hot keys to register: none while the tools are off, and no F1 / F3 while Snipaste runs.
func snipHotKeysToRegister(_ keys: [SnipHotKey], toolsOn: Bool, snipaste: Bool) -> [SnipHotKey] {
    if !toolsOn { return [] }
    return snipaste ? keys.filter { !snipSnipasteHolds($0) } : keys
}

func snipHotKeysToRegister(preset: SnipPreset, toolsOn: Bool, snipaste: Bool) -> [SnipHotKey] {
    snipHotKeysToRegister(preset.keys, toolsOn: toolsOn, snipaste: snipaste)
}

func snipCarbonModifiers(_ flags: NSEvent.ModifierFlags) -> UInt32 {
    var value = 0
    if flags.contains(.command) { value |= cmdKey }
    if flags.contains(.shift) { value |= shiftKey }
    if flags.contains(.option) { value |= optionKey }
    if flags.contains(.control) { value |= controlKey }
    return UInt32(value)
}

// MARK: - Keys while a menu of the app is open

/// What a key press does while a menu of the app is tracking.
enum SnipMenuKey: Equatable {
    /// Not one of the registered keys: the menu handles it.
    case pass
    /// A repeat of a registered key: neither an action nor the menu's.
    case swallow
    case press(SnipHotKeyAction)
}

/// `registered` are the hot keys now registered. fn, Caps Lock and the keypad flag do not count.
func snipMenuKey(keyCode: UInt32, flags: NSEvent.ModifierFlags, isRepeat: Bool, registered: [SnipHotKey]) -> SnipMenuKey {
    let pressed = SnipShortcut(keyCode: keyCode, modifiers: flags)
    guard let key = registered.first(where: { SnipShortcut(keyCode: $0.keyCode, modifiers: $0.modifiers) == pressed }) else { return .pass }
    return isRepeat ? .swallow : .press(key.action)
}

/// The modifiers of a Carbon raw key event.
func snipFlags(carbon: UInt32) -> NSEvent.ModifierFlags {
    let pairs: [(Int, NSEvent.ModifierFlags)] = [(cmdKey, .command), (shiftKey, .shift), (optionKey, .option), (controlKey, .control)]
    return pairs.reduce(into: []) { flags, pair in if carbon & UInt32(pair.0) != 0 { flags.insert(pair.1) } }
}

// MARK: - The real registrar

private let snipHotKeySignature: OSType = 0x54_41_53_4E // "TASN"

/// Carbon hot keys. `onPress` is called on the main thread.
///
/// While a menu is tracking, Carbon does not deliver a hot key, and the registered combination does not reach the menu either.
/// So the hot keys are unregistered while a menu of the app is open and the raw key presses are matched against them instead,
/// the way the MIT-licensed library sindresorhus/KeyboardShortcuts does it: from macOS 14 a run loop observer in the event
/// tracking mode and a local event monitor, before that Carbon's raw key events.
final class SnipHotKeyCenter {
    var onPress: (SnipHotKeyAction) -> Void = { _ in }
    /// The keys in effect; `reference` is nil while a menu is open.
    private var registered: [(key: SnipHotKey, reference: EventHotKeyRef?)] = []
    private var handler: EventHandlerRef?
    private var menuOpen = false
    private weak var openMenu: NSMenu?
    private var afterClose: [() -> Void] = []
    private var observers: [NSObjectProtocol] = []
    private var runLoopObserver: CFRunLoopObserver?
    private var eventMonitor: Any?
    private var rawEvents = false

    init() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: nil) { [weak self] note in
                self?.menuChanged(open: true, menu: note.object as? NSMenu)
            },
            center.addObserver(forName: NSMenu.didEndTrackingNotification, object: nil, queue: nil) { [weak self] _ in
                self?.menuChanged(open: false, menu: nil)
            }
        ]
    }

    private func installHandler() {
        if handler != nil { return }
        var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed))
        InstallEventHandler(GetEventDispatcherTarget(), { _, event, context in
            guard let event = event, let context = context else { return OSStatus(eventNotHandledErr) }
            let center = Unmanaged<SnipHotKeyCenter>.fromOpaque(context).takeUnretainedValue()
            return center.handle(event)
        }, 1, &type, Unmanaged.passUnretained(self).toOpaque(), &handler)
    }

    private func handle(_ event: EventRef) -> OSStatus {
        let unhandled = OSStatus(eventNotHandledErr)
        if GetEventKind(event) == UInt32(kEventRawKeyDown) {
            var code: UInt32 = 0
            var modifiers: UInt32 = 0
            guard GetEventParameter(event, EventParamName(kEventParamKeyCode), EventParamType(typeUInt32), nil,
                                    MemoryLayout<UInt32>.size, nil, &code) == noErr,
                  GetEventParameter(event, EventParamName(kEventParamKeyModifiers), EventParamType(typeUInt32), nil,
                                    MemoryLayout<UInt32>.size, nil, &modifiers) == noErr else { return unhandled }
            return menuKeyDown(keyCode: code, flags: snipFlags(carbon: modifiers), isRepeat: false) ? noErr : unhandled
        }
        var id = EventHotKeyID()
        let status = GetEventParameter(event, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil,
                                       MemoryLayout<EventHotKeyID>.size, nil, &id)
        guard status == noErr, id.signature == snipHotKeySignature, let action = SnipHotKeyAction(rawValue: id.id) else { return unhandled }
        onPress(action)
        return noErr
    }

    private func systemRegister(_ key: SnipHotKey) -> EventHotKeyRef? {
        var reference: EventHotKeyRef?
        let id = EventHotKeyID(signature: snipHotKeySignature, id: key.action.rawValue)
        let status = RegisterEventHotKey(key.keyCode, snipCarbonModifiers(key.modifiers), id, GetEventDispatcherTarget(),
                                         OptionBits(kEventHotKeyExclusive), &reference)
        return status == noErr ? reference : nil
    }

    /// False when the key cannot be registered (another app holds it).
    func register(_ key: SnipHotKey) -> Bool {
        installHandler()
        guard let made = systemRegister(key) else { return false }
        // With a menu open the attempt only tells whether the key is free.
        if menuOpen { UnregisterEventHotKey(made) }
        registered.append((key, menuOpen ? nil : made))
        watchRawKeys()
        return true
    }

    func unregisterAll() {
        registered.forEach { if let reference = $0.reference { UnregisterEventHotKey(reference) } }
        registered = []
        watchRawKeys()
    }

    // MARK: Menus

    /// Closes the open menu, then calls `done`; at once when none is open.
    func closeMenus(_ done: @escaping () -> Void) {
        guard menuOpen, let menu = openMenu else { done(); return }
        afterClose.append(done)
        menu.cancelTrackingWithoutAnimation()
    }

    private func menuChanged(open: Bool, menu: NSMenu?) {
        openMenu = menu
        guard open != menuOpen else { return }
        menuOpen = open
        for index in registered.indices {
            if open {
                if let reference = registered[index].reference { UnregisterEventHotKey(reference) }
                registered[index].reference = nil
            } else {
                registered[index].reference = systemRegister(registered[index].key)
            }
        }
        watchRawKeys()
        if !open {
            let waiting = afterClose
            afterClose = []
            // After the tracking loop has returned.
            waiting.forEach { DispatchQueue.main.async(execute: $0) }
        }
    }

    /// True when the press is used up.
    private func menuKeyDown(keyCode: UInt32, flags: NSEvent.ModifierFlags, isRepeat: Bool) -> Bool {
        switch snipMenuKey(keyCode: keyCode, flags: flags, isRepeat: isRepeat, registered: registered.map { $0.key }) {
        case .pass: return false
        case .swallow: return true
        case .press(let action):
            onPress(action)
            return true
        }
    }

    private func menuKeyDown(_ event: NSEvent) -> Bool {
        menuKeyDown(keyCode: UInt32(event.keyCode), flags: event.modifierFlags, isRepeat: event.isARepeat)
    }

    /// Listens for raw key presses only while a menu is open and keys are in effect.
    private func watchRawKeys() {
        let wanted = menuOpen && !registered.isEmpty
        if #available(macOS 14.0, *) {
            if wanted { startMonitors() } else { stopMonitors() }
        } else if wanted != rawEvents, let handler = handler {
            var type = EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventRawKeyDown))
            if wanted { AddEventTypesToHandler(handler, 1, &type) } else { RemoveEventTypesFromHandler(handler, 1, &type) }
            rawEvents = wanted
        }
    }

    private func startMonitors() {
        if runLoopObserver != nil { return }
        // The menu takes some keys before AppKit dispatches them: the head of the queue is looked at on every turn of the
        // tracking loop. Only a key press at the head is taken out, so that mouse moves are left to the menu.
        let observer = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeSources.rawValue, true, 0) { [weak self] _, _ in
            var others: [NSEvent] = []
            while let head = NSApp.nextEvent(matching: .any, until: nil, inMode: .eventTracking, dequeue: false), head.type == .keyDown,
                  let event = NSApp.nextEvent(matching: .keyDown, until: nil, inMode: .eventTracking, dequeue: true) {
                if self?.menuKeyDown(event) != true { others.append(event) }
            }
            others.reversed().forEach { NSApp.postEvent($0, atStart: true) }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), observer, CFRunLoopMode(RunLoop.Mode.eventTracking.rawValue as CFString))
        runLoopObserver = observer
        // Keys such as the function keys can come through NSApplication.sendEvent instead.
        eventMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
            self?.menuKeyDown(event) == true ? nil : event
        }
    }

    private func stopMonitors() {
        if let observer = runLoopObserver { CFRunLoopObserverInvalidate(observer) }
        runLoopObserver = nil
        if let monitor = eventMonitor { NSEvent.removeMonitor(monitor) }
        eventMonitor = nil
    }
}

// MARK: - Keys of the overlay

enum SnipKey: Equatable {
    case cancel, copy, save, pin, recognise, undo, redo, copyColor
    case nudge(CGFloat, CGFloat)
}

/// What a key does in the capture overlay. `characters` is charactersIgnoringModifiers; `pin` is the pin shortcut in effect.
func snipKey(keyCode: UInt16, characters: String, flags: NSEvent.ModifierFlags,
             pin: SnipShortcut? = SnipShortcut(keyCode: UInt32(kVK_F3))) -> SnipKey? {
    if SnipShortcut(keyCode: UInt32(keyCode), modifiers: flags) == pin { return .pin }
    let command = flags.contains(.command)
    let shift = flags.contains(.shift)
    let other = flags.contains(.control) || flags.contains(.option)
    if other { return nil }
    let letter = characters.lowercased()
    if command {
        switch letter {
        case "s": return .save
        case "c": return .copy
        case "z": return shift ? .redo : .undo
        default: return nil
        }
    }
    let step: CGFloat = shift ? 10 : 1
    switch Int(keyCode) {
    case kVK_Escape: return .cancel
    case kVK_Return, kVK_ANSI_KeypadEnter: return .copy
    case kVK_LeftArrow: return .nudge(-step, 0)
    case kVK_RightArrow: return .nudge(step, 0)
    case kVK_UpArrow: return .nudge(0, -step)
    case kVK_DownArrow: return .nudge(0, step)
    default: break
    }
    switch letter {
    case "p": return .pin
    case "t": return .recognise
    case "c": return .copyColor
    default: return nil
    }
}
