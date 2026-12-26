import AppKit

// Two open pages form an L. Render at each of the native Finder icon sizes.
for size in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let n = size * scale
        let image = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: n, pixelsHigh: n, bitsPerSample: 8,
            samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
        let transform = NSAffineTransform()
        transform.scale(by: CGFloat(n) / 1024)
        transform.concat()
        let square = NSBezierPath(roundedRect: NSRect(x: 96, y: 96, width: 832, height: 832), xRadius: 185, yRadius: 185)
        NSGradient(starting: NSColor(calibratedRed: 0.16, green: 0.49, blue: 0.37, alpha: 1),
                   ending: NSColor(calibratedRed: 0.02, green: 0.36, blue: 0.25, alpha: 1))!.draw(in: square, angle: -70)
        func page(_ points: [(Int, Int)], _ alpha: CGFloat) {
            let path = NSBezierPath()
            for (i,p) in points.enumerated() {
                let v = NSPoint(x: p.0, y: p.1)
                if i == 0 { path.move(to: v) } else { path.line(to: v) }
            }
            path.close()
            NSColor.white.withAlphaComponent(alpha).setFill()
            path.fill()
        }
        page([(287,765),(430,710),(430,410),(751,410),(751,280),(430,280),(287,335)], 1)
        page([(483,458),(483,705),(719,777),(719,530)], 0.65)
        let suffix = scale == 1 ? "" : "@2x"
        let url = URL(fileURLWithPath: CommandLine.arguments[1]).appendingPathComponent("icon_\(size)x\(size)\(suffix).png")
        try image.representation(using: .png, properties: [:])!.write(to: url)
    }
}
