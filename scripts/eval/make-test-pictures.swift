// Draws the three pictures the eval hands to the picture reader, so their content is known:
//   swiftc -O make-test-pictures.swift -o /tmp/make-test-pictures && /tmp/make-test-pictures <outdir>
//   orange.png  1000x1000  one orange on a plain background, no text
//   review.png  1080x1920  a phone screenshot of a customer review (Thai text)
//   promo.png   1600x900   a wide promotion banner (Thai text)
import AppKit

let out = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : "."
try? FileManager.default.createDirectory(atPath: out, withIntermediateDirectories: true)

func draw(_ name: String, _ w: Int, _ h: Int, _ body: (CGContext, CGFloat, CGFloat) -> Void) {
  let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: w, pixelsHigh: h, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
  let g = NSGraphicsContext(bitmapImageRep: rep)!
  NSGraphicsContext.current = g
  body(g.cgContext, CGFloat(w), CGFloat(h))
  g.flushGraphics()
  try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: "\(out)/\(name)"))
  print("wrote \(out)/\(name)")
}
func fill(_ c: CGContext, _ rect: CGRect, _ color: NSColor, radius: CGFloat = 0) {
  c.setFillColor(color.cgColor)
  c.addPath(CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil))
  c.fillPath()
}
func text(_ s: String, _ x: CGFloat, _ y: CGFloat, size: CGFloat, color: NSColor = .black, bold: Bool = false) {
  let font = NSFont(name: bold ? "Thonburi-Bold" : "Thonburi", size: size) ?? NSFont.systemFont(ofSize: size, weight: bold ? .bold : .regular)
  // y is the bottom of the line (the context is not flipped)
  NSAttributedString(string: s, attributes: [.font: font, .foregroundColor: color]).draw(at: CGPoint(x: x, y: y))
}
let rgb = { (r: CGFloat, g: CGFloat, b: CGFloat) in NSColor(deviceRed: r / 255, green: g / 255, blue: b / 255, alpha: 1) }

draw("orange.png", 1000, 1000) { c, w, h in
  fill(c, CGRect(x: 0, y: 0, width: w, height: h), rgb(250, 246, 238))
  fill(c, CGRect(x: 260, y: 170, width: 520, height: 60), rgb(225, 215, 198), radius: 30) // shadow
  fill(c, CGRect(x: 220, y: 200, width: 560, height: 560), rgb(245, 140, 20), radius: 280)
  fill(c, CGRect(x: 300, y: 520, width: 150, height: 130), rgb(255, 180, 80), radius: 65) // highlight
  fill(c, CGRect(x: 485, y: 735, width: 30, height: 70), rgb(96, 64, 32), radius: 10) // stem
  c.saveGState(); c.translateBy(x: 520, y: 800); c.rotate(by: -0.5)
  fill(c, CGRect(x: 0, y: -40, width: 210, height: 90), rgb(60, 150, 60), radius: 45); c.restoreGState()
}

draw("review.png", 1080, 1920) { c, w, h in
  fill(c, CGRect(x: 0, y: 0, width: w, height: h), rgb(242, 242, 245))
  fill(c, CGRect(x: 0, y: h - 200, width: w, height: 200), .white)
  text("รีวิวจากลูกค้า", 60, h - 190, size: 64, bold: true)
  fill(c, CGRect(x: 40, y: h - 1040, width: w - 80, height: 780), .white, radius: 36)
  fill(c, CGRect(x: 90, y: h - 420, width: 110, height: 110), rgb(255, 200, 210), radius: 55)
  text("คุณเมย์", 230, h - 400, size: 50, bold: true)
  text("ซื้อแล้ว 3 ครั้ง", 230, h - 470, size: 38, color: rgb(120, 120, 130))
  text("★★★★★", 90, h - 590, size: 72, color: rgb(250, 170, 0))
  text("ใช้มา 2 อาทิตย์ ผิวดูใสขึ้นจริง", 90, h - 720, size: 58, bold: true)
  text("เนื้อบางเบา ซึมไว ไม่เหนียว", 90, h - 820, size: 50)
  text("ส่งไว แพ็กดีมาก", 90, h - 910, size: 50, color: rgb(90, 90, 100))
  fill(c, CGRect(x: 40, y: h - 1500, width: w - 80, height: 400), .white, radius: 36)
  text("คุณฝน", 90, h - 1230, size: 50, bold: true)
  text("★★★★☆", 90, h - 1330, size: 60, color: rgb(250, 170, 0))
  text("กลิ่นหอมอ่อน ๆ ใช้ดีค่ะ", 90, h - 1440, size: 50)
}

draw("promo.png", 1600, 900) { c, w, h in
  fill(c, CGRect(x: 0, y: 0, width: w, height: h), rgb(255, 92, 60))
  fill(c, CGRect(x: 70, y: 70, width: w - 140, height: h - 140), rgb(255, 244, 214), radius: 60)
  text("โปร 1 แถม 1", 150, h - 420, size: 210, color: rgb(220, 40, 30), bold: true)
  text("เซรั่มวิตามินซี 290 บาท", 150, h - 600, size: 96, bold: true)
  text("วันนี้ถึงสิ้นเดือน", 150, h - 730, size: 70, color: rgb(110, 80, 40))
}
