import CoreGraphics
import Foundation
// PROBE (temporary): turns the wheel over a point, some lines at a time.
let a = CommandLine.arguments
let at = CGPoint(x: Double(a[1])!, y: Double(a[2])!)
CGWarpMouseCursorPosition(at)
CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
for _ in 0..<Int(a[4])! {
  let e = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(a[3])!, wheel2: 0, wheel3: 0)!
  e.location = at
  e.post(tap: .cghidEventTap)
  usleep(16000)
}
print("trusted", CGPreflightPostEventAccess())
