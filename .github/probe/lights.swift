import AppKit
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let w = NSWindow(contentRect: NSRect(x: 100, y: 100, width: 900, height: 600),
                 styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
w.titlebarAppearsTransparent = true
w.titleVisibility = .hidden
func spin(_ s: Double) { RunLoop.main.run(until: Date(timeIntervalSinceNow: s)) }
func dump(_ label: String) {
  let c = w.standardWindowButton(.closeButton)!, bar = c.superview!, box = bar.superview!
  let r = c.convert(c.bounds, to: nil)
  print("\(label): middle \(w.frame.height - r.midY) from top, left \(r.minX) | close \(c.frame) bar \(bar.frame) flipped \(bar.isFlipped) box \(box.frame)")
}
func inset(_ x: Double, _ y: Double) {
  let c = w.standardWindowButton(.closeButton)!, m = w.standardWindowButton(.miniaturizeButton)!, z = w.standardWindowButton(.zoomButton)!
  let box = c.superview!.superview!
  let h = c.frame.height + y
  var r = box.frame; r.size.height = h; r.origin.y = w.frame.height - h; box.frame = r
  let gap = m.frame.minX - c.frame.minX
  for (i, b) in [c, m, z].enumerated() { b.setFrameOrigin(NSPoint(x: x + Double(i) * gap, y: b.frame.minY)) }
}
let url = URL(fileURLWithPath: "/etc/hosts")
print(ProcessInfo.processInfo.operatingSystemVersionString)
dump("not shown yet")
w.makeKeyAndOrderFront(nil); app.activate(ignoringOtherApps: true); spin(0.5)
dump("default")
for y in [13.0, 21.0, 26.0] { inset(14, y); dump("inset y=\(y)"); spin(0.3); dump("  later") }
w.title = "a"; dump("title set"); spin(0.3); dump("  later")
inset(14, 21); dump("inset"); w.representedURL = url; dump("file set"); spin(0.3); dump("  later")
inset(14, 21); dump("inset after the file"); spin(0.3); dump("  later")
w.title = "b"; inset(14, 21); dump("title, inset"); spin(0.3); dump("  later")
w.representedURL = nil; inset(14, 21); dump("file cleared, inset"); spin(0.3); dump("  later")
w.setContentSize(NSSize(width: 1000, height: 640)); dump("resized"); spin(0.3); dump("  later")
