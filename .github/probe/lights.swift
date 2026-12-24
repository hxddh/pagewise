import AppKit
let app = NSApplication.shared
app.setActivationPolicy(.regular)
func spin(_ s: Double) { RunLoop.main.run(until: Date(timeIntervalSinceNow: s)) }
func run(_ later: Bool) {
  print("\n===== \(later ? "watch, and once more on the next turn" : "watch only") =====")
  let w = NSWindow(contentRect: NSRect(x: 60, y: 60, width: 900, height: 600),
                   styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
  w.isReleasedWhenClosed = false
  w.titlebarAppearsTransparent = true
  w.titleVisibility = .hidden
  let kinds: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
  func all() -> [NSButton] { kinds.map { w.standardWindowButton($0)! } }
  func bar() -> NSView { all()[0].superview!.superview! }
  func state() -> String {
    let mids = all().map { b -> String in let r = b.convert(b.bounds, to: nil); return "\(r.minX)/\(w.frame.height - r.midY)" }
    return "left/middle \(mids.joined(separator: " ")) bar \(bar().frame.height)"
  }
  let step = all()[1].frame.minX - all()[0].frame.minX
  func put() {
    var r = bar().frame; r.origin.y = w.frame.height - 40; r.size.height = 40
    if bar().frame != r { bar().frame = r }
    for (i, b) in all().enumerated() {
      let p = NSPoint(x: 14 + Double(i) * step, y: 9)
      if b.frame.origin != p { b.setFrameOrigin(p) }
    }
  }
  var busy = false, queued = false, log = false
  let names = ["close", "minimize", "zoom", "bar"]
  func heard(_ who: String, _ v: NSView?) {
    if log {
      let by = Thread.callStackSymbols.dropFirst(5).prefix(16).map { $0.split(separator: " ", omittingEmptySubsequences: true).dropFirst(3).prefix(2).joined(separator: " ") }.filter { !$0.contains("CoreFoundation") && !$0.contains("CFNOTIF") }
      print("    \(busy ? "(ours) " : "")\(who) \(v.map { "\($0.frame)" } ?? "")\(busy ? "" : " by \(by.prefix(8).joined(separator: " < "))")")
    }
    if busy { return }
    busy = true; put(); busy = false
    if later && !queued { queued = true; DispatchQueue.main.async { queued = false; busy = true; put(); busy = false } }
  }
  put()
  for (i, v) in (all() + [bar()]).enumerated() {
    v.postsFrameChangedNotifications = true
    NotificationCenter.default.addObserver(forName: NSView.frameDidChangeNotification, object: v, queue: nil) { _ in heard(names[i], v) }
  }
  NotificationCenter.default.addObserver(forName: NSWindow.didUpdateNotification, object: w, queue: nil) { _ in if log { print("    window updated") }; if !busy { busy = true; put(); busy = false } }
  func step(_ name: String, _ f: () -> Void) {
    log = !later
    print("  \(name)"); f(); print("    now:   \(state())"); spin(0.4); print("    later: \(state())")
    log = false
  }
  step("shown") { w.makeKeyAndOrderFront(nil); app.activate(ignoringOtherApps: true) }
  step("title") { w.title = "a" }
  step("file") { w.representedURL = URL(fileURLWithPath: "/etc/hosts") }
  step("title again") { w.title = "b — PageWise" }
  step("sized") { w.setContentSize(NSSize(width: 960, height: 640)) }
  step("content replaced") { w.contentView = NSView() }
  step("not key") { w.resignKey() }
  step("zoomed") { w.zoom(nil) }
  step("appearance") { w.appearance = NSAppearance(named: .darkAqua) }
  step("full screen in") { w.toggleFullScreen(nil); spin(2) }
  step("full screen out") { w.toggleFullScreen(nil); spin(2) }
  let rep = w.contentView!.superview!.bitmapImageRepForCachingDisplay(in: w.contentView!.superview!.bounds)
  _ = rep
  w.orderOut(nil)
}
print(ProcessInfo.processInfo.operatingSystemVersionString)
run(false)
run(true)
