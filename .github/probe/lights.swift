import AppKit
let app = NSApplication.shared
app.setActivationPolicy(.regular)
func spin(_ s: Double) { RunLoop.main.run(until: Date(timeIntervalSinceNow: s)) }
func run() {
  let w = NSWindow(contentRect: NSRect(x: 60, y: 60, width: 900, height: 600),
                   styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
  w.isReleasedWhenClosed = false
  w.titlebarAppearsTransparent = true
  w.titleVisibility = .hidden
  w.collectionBehavior = [.fullScreenPrimary]
  let kinds: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
  func all() -> [NSButton] { kinds.map { w.standardWindowButton($0)! } }
  func bar() -> NSView { all()[0].superview!.superview! }
  func state() -> String {
    let mids = all().map { b -> String in let r = b.convert(b.bounds, to: nil); return "\(r.minX)/\(w.frame.height - r.midY)" }
    return "left/middle \(mids.joined(separator: " ")) bar \(bar().frame.height)"
  }
  let c = all()[0].frame, gap = all()[1].frame.minX - c.minX
  let height = 24 + c.minY + c.height / 2
  print("the system's: \(state()) \(c)")
  var full = false, puts = 0, moves = 0
  func put() {
    puts += 1
    var r = bar().frame; r.origin.y = w.frame.height - height; r.size.height = height
    if bar().frame != r { bar().frame = r; moves += 1 }
    for (i, b) in all().enumerated() {
      let p = NSPoint(x: 14 + Double(i) * gap, y: c.minY)
      if b.frame.origin != p { b.setFrameOrigin(p); moves += 1 }
    }
  }
  put()
  let look = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, 1_000_000) { _, _ in if !full { put() } }
  CFRunLoopAddObserver(CFRunLoopGetMain(), look, .commonModes)
  let center = NotificationCenter.default
  for v in all() + [bar()] {
    v.postsFrameChangedNotifications = true
    center.addObserver(forName: NSView.frameDidChangeNotification, object: v, queue: nil) { _ in CFRunLoopWakeUp(CFRunLoopGetMain()) }
  }
  center.addObserver(forName: NSWindow.willEnterFullScreenNotification, object: w, queue: nil) { _ in print("    will enter"); full = true }
  center.addObserver(forName: NSWindow.didEnterFullScreenNotification, object: w, queue: nil) { _ in print("    did enter") }
  center.addObserver(forName: NSWindow.didExitFullScreenNotification, object: w, queue: nil) { _ in print("    did exit"); full = false; CFRunLoopWakeUp(CFRunLoopGetMain()) }
  // What is on the way to the screen when the run loop is about to sleep, which is when it is drawn.
  var drawn = ""
  let watcher = CFRunLoopObserverCreateWithHandler(nil, CFRunLoopActivity.beforeWaiting.rawValue, true, 1_999_999) { _, _ in if !full && drawn.isEmpty { drawn = state() } }
  CFRunLoopAddObserver(CFRunLoopGetMain(), watcher, .commonModes)
  func step(_ name: String, _ wait: Double = 0.5, _ f: () -> Void) {
    puts = 0; moves = 0; drawn = ""
    f(); spin(wait)
    print("  \(name): first drawn \(drawn) | later \(state()) | puts \(puts) moves \(moves)")
    fflush(stdout)
  }
  step("shown") { w.makeKeyAndOrderFront(nil); app.activate(ignoringOtherApps: true) }
  step("title") { w.title = "a" }
  step("file") { w.representedURL = URL(fileURLWithPath: "/etc/hosts") }
  step("file and title") { w.representedURL = nil; w.title = "b — PageWise" }
  step("sized") { w.setContentSize(NSSize(width: 960, height: 640)) }
  step("content replaced") { w.contentView = NSView() }
  step("not key") { w.resignKey() }
  step("zoomed") { w.zoom(nil) }
  step("appearance") { w.appearance = NSAppearance(named: .darkAqua) }
  step("full screen in", 15) { w.toggleFullScreen(nil) }
  print("    full screen: \(w.styleMask.contains(.fullScreen))")
  step("title in full screen") { w.title = "c" }
  step("full screen out", 15) { w.toggleFullScreen(nil) }
  print("    full screen: \(w.styleMask.contains(.fullScreen))")
  step("title after") { w.title = "d" }
}
print(ProcessInfo.processInfo.operatingSystemVersionString)
run()
