// T-Agent.app: the merged title bar, without a separate title bar, the window buttons over the page's top-left corner
// ("The merged title bar" in docs/design/mac-app.md is the contract with the page). Here: the decision, the values the page
// is told, the script that runs in the page, the buttons' place and the drag. MainWindow.swift wires them. See main.swift.
import AppKit
import WebKit

// MARK: - Decisions and values

/// The height of the page's top row in CSS px; the window buttons are centred on it.
let windowTopRow: CGFloat = 40
/// The space after the zoom button that still belongs to the buttons' area, in points.
let windowButtonsGap: CGFloat = 12

/// Merged only for a loaded page that declares it and while the title has no note to show (the title is hidden when merged).
func windowChromeMerged(showingPage: Bool, pageDeclares: Bool, titleNote: String?) -> Bool {
    showingPage && pageDeclares && titleNote == nil
}

/// What the page is told. `buttonsWidth` and `topRow` are CSS px.
struct WindowChromeValues: Equatable {
    /// False while the window keeps its title bar: the page then gets no attribute and no variables.
    var allowed: Bool
    var buttonsWidth: Int
    var topRow: Int
}

/// `buttonsRight` is the right end of the zoom button in points from the window's left edge. CSS px grow with the page zoom,
/// so the width is divided by it (rounded up); in full screen the buttons are not over the page.
func windowChromeValues(allowed: Bool, buttonsRight: CGFloat, fullScreen: Bool, pageZoom: CGFloat) -> WindowChromeValues {
    let zoom = pageZoom > 0 ? pageZoom : 1
    let width = fullScreen ? 0 : Int(((buttonsRight + windowButtonsGap) / zoom - 0.001).rounded(.up))
    return WindowChromeValues(allowed: allowed, buttonsWidth: width, topRow: Int(windowTopRow))
}

/// The height in points of the strip at the top of the window that the page's top row covers.
func windowTopStrip(pageZoom: CGFloat) -> CGFloat { (windowTopRow * pageZoom).rounded() }

/// What a double click on a drag area does, by the person's setting (System Settings → Desktop & Dock; the global defaults
/// `AppleActionOnDoubleClick`, before it `AppleMiniaturizeOnDoubleClick`). "Fill" has no public call, so it zooms.
enum TitleBarDoubleClick: Equatable {
    case zoom, minimize, nothing
}

func titleBarDoubleClick(action: String?, miniaturizeOnDoubleClick: Bool) -> TitleBarDoubleClick {
    switch action {
    case "Minimize": return .minimize
    case "None": return .nothing
    case nil: return miniaturizeOnDoubleClick ? .minimize : .zoom
    default: return .zoom
    }
}

/// A `tagentWindow` message of the page script.
enum WindowChromeMessage: Equatable {
    /// The document declares, or does not declare, the merged title bar.
    case page(declares: Bool)
    /// The primary button went down on a drag area.
    case drag
}

/// Taken only from the top frame of the server's own origin.
func windowChromeMessage(body: Any?, mainFrame: Bool, scheme: String, host: String, port: Int, server: URL) -> WindowChromeMessage? {
    guard mainFrame, sameOrigin(scheme: scheme, host: host, port: port, server: server),
          let fields = body as? [String: Any], let type = fields["type"] as? String else { return nil }
    if type == "drag" { return .drag }
    if type == "page", let declares = fields["declares"] as? Bool { return .page(declares: declares) }
    return nil
}

// MARK: - The page script

/// Runs in the top frame at document start, in the app's own content world (the page's scripts cannot reach the handler).
/// test/mac-app-window-chrome.test.js takes the text between the raw string's quotes and runs it with a fake DOM.
let windowChromeScript = #"""
    (function (global, config) {
      'use strict';
      var doc = global.document;
      // Controls that take the press themselves; a drag area never starts a drag from inside one.
      var CONTROLS = 'button, a[href], input, select, textarea, label, summary, audio[controls], video[controls], [contenteditable]:not([contenteditable="false"]), '
        + '[draggable="true"], [role="button"], [role="tab"], [role="link"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], '
        + '[role="combobox"], [role="listbox"], [role="option"], [role="slider"], [role="textbox"], [data-window-no-drag]';
      var declares = false;

      function post(message) {
        var handlers = global.webkit && global.webkit.messageHandlers;
        if (handlers && handlers.tagentWindow) handlers.tagentWindow.postMessage(message);
      }

      function apply() {
        var root = doc.documentElement;
        if (!root) return;
        if (declares && config.allowed) {
          root.style.setProperty('--ta-window-buttons-width', config.buttonsWidth + 'px');
          root.style.setProperty('--ta-window-top-row', config.topRow + 'px');
          root.setAttribute('data-window-chrome', 'merged');
        } else if (root.getAttribute('data-window-chrome') !== null) {
          root.removeAttribute('data-window-chrome');
          root.style.removeProperty('--ta-window-buttons-width');
          root.style.removeProperty('--ta-window-top-row');
        }
      }

      function declared() {
        return !!doc.querySelector('head > meta[name="ta-window-chrome"][content="merged"]');
      }

      function report() {
        declares = declared();
        apply();
        post({ type: 'page', declares: declares });
      }

      // The innermost match wins: a control (or no-drag) inside a drag area does not drag.
      function startsDrag(target) {
        for (var node = target; node; node = node.parentNode) {
          if (node.nodeType !== 1) continue;
          if (node.matches(CONTROLS)) return false;
          if (node.matches('[data-window-drag]')) return true;
        }
        return false;
      }

      global.taWindowChrome = {
        update: function (next) { config = next; apply(); },
        startsDrag: startsDrag
      };

      global.addEventListener('mousedown', function (event) {
        if (!declares || !config.allowed || event.button !== 0 || event.ctrlKey || !event.isTrusted) return;
        var path = event.composedPath ? event.composedPath() : [event.target];
        if (!startsDrag(path[0])) return;
        // No text selection and no focus change from a press that moves the window.
        event.preventDefault();
        post({ type: 'drag' });
      }, true);

      // The meta is usually parsed before the body: apply as soon as it is there, so the first paint already has the room.
      var observer = new global.MutationObserver(function () {
        if (!declared()) return;
        observer.disconnect();
        report();
      });
      observer.observe(doc, { childList: true, subtree: true });
      doc.addEventListener('DOMContentLoaded', function () {
        observer.disconnect();
        report();
      });
      // A page that comes back from the back / forward cache does not run this script again.
      global.addEventListener('pageshow', function (event) { if (event.persisted) report(); });
    })(window, __CONFIG__);
    """#

/// The values as the script's configuration object.
func windowChromeConfig(_ values: WindowChromeValues) -> String {
    "{ allowed: \(values.allowed), buttonsWidth: \(values.buttonsWidth), topRow: \(values.topRow) }"
}

func windowChromeSource(_ values: WindowChromeValues) -> String {
    windowChromeScript.replacingOccurrences(of: "__CONFIG__", with: windowChromeConfig(values))
}

// MARK: - The web view

/// The window's web view. It keeps the last press, which the drag needs (the page's message arrives after the event), and
/// while merged it takes the first click in the top strip, so an inactive window is dragged by its top row as by a title bar.
final class PageWebView: WKWebView {
    private(set) var lastMouseDown: NSEvent?
    /// The height of the top strip that takes the first click, 0 while the window has its title bar.
    var topStrip: CGFloat = 0

    override func mouseDown(with event: NSEvent) {
        lastMouseDown = event
        super.mouseDown(with: event)
    }

    override var mouseDownCanMoveWindow: Bool { false }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool {
        if let event = event, topStrip > 0 {
            let point = convert(event.locationInWindow, from: nil)
            let fromTop = isFlipped ? point.y : bounds.height - point.y
            if fromTop >= 0 && fromTop < topStrip { return true }
        }
        return super.acceptsFirstMouse(for: event)
    }
}

// MARK: - The window buttons

/// Places the native window buttons for the merged title bar and puts them back. Their x stays the system's; only the title
/// bar's container grows to the top strip, so that they are centred in it and still get their clicks and hover looks.
final class WindowButtons {
    /// The height of the system's title bar container, read before the first change.
    private var standardHeight: CGFloat?
    private var standardY: CGFloat?

    private func views(_ window: NSWindow) -> (buttons: [NSButton], bar: NSView, container: NSView)? {
        let buttons = [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].compactMap { window.standardWindowButton($0) }
        guard buttons.count == 3, let bar = buttons[0].superview, let container = bar.superview else { return nil }
        return (buttons, bar, container)
    }

    /// The right end of the zoom button from the window's left edge.
    func right(_ window: NSWindow) -> CGFloat {
        guard let zoom = window.standardWindowButton(.zoomButton), let bar = zoom.superview else { return 0 }
        return bar.convert(zoom.frame, to: nil).maxX
    }

    /// `strip` nil: the system's place. Called again after anything that makes AppKit lay the title bar out.
    func place(_ window: NSWindow, strip: CGFloat?) {
        // In full screen AppKit owns the title bar (it slides down from the top edge).
        if window.styleMask.contains(.fullScreen) { return }
        guard let (buttons, bar, container) = views(window) else { return }
        if strip == nil && standardHeight == nil { return }
        if standardHeight == nil {
            standardHeight = container.frame.height
            standardY = buttons[0].frame.minY
        }
        guard let height = strip ?? standardHeight, let superview = container.superview else { return }
        var frame = container.frame
        frame.size.height = height
        frame.origin.y = superview.bounds.height - height
        if container.frame != frame { container.frame = frame }
        if bar.frame != container.bounds { bar.frame = container.bounds }
        for button in buttons {
            let y = strip == nil ? (standardY ?? button.frame.minY) : ((height - button.frame.height) / 2).rounded()
            if button.frame.minY != y { button.setFrameOrigin(NSPoint(x: button.frame.minX, y: y)) }
        }
    }
}
