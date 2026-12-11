// El render nativo: el mismo props.json que Remotion (render/src), compuesto con las piezas de Apple, que es como
// trabajan Final Cut o Fotos: AVFoundation lee los clips con el decodificador por hardware, Core Image pinta en la GPU
// (Metal), Core Text escribe, y AVAssetWriter codifica por hardware. Sigue render/src al pie de la letra (cada función
// dice de qué pieza sale) y trabaja como Chrome: en sRGB sin linealizar, con los valores de los clips tal cual. Solo
// la imagen: el sonido lo mezcla tm (`tm.native.mux`). Escribe «Rendered n/m» como Remotion, para la barra de la app.
// Uso: render <props.json> <carpeta pública> <salida.mp4> [calidad 0–1, 0,7 si no] (sin sonido)
import AppKit
import AVFoundation
import CoreImage
import CoreImage.CIFilterBuiltins
import CoreText
import Foundation
import Metal

struct Motion: Decodable {
  let type: String; let fit: String?; let aspect: Double?; let start: [Double]?; let end: [Double]?
  let from: Double?; let to: Double?
}
struct Card: Decodable { let text: String }
struct Item: Decodable {
  let kind: String; let from: Int; let durationInFrames: Int; let file: String?; let pair_file: String?
  let motion: Motion; let transition_in: String; let accent: String; let extend: Int; let transitionFrames: Int
  let fadeBlack: Int?; let card: Card?; let fadeIn: Int?; let fadeOut: Int?
  let sides: [String]?  // un par con vídeo: qué es cada lado ("photo" | "video"); sin él, dos fotos
}
struct Title: Decodable { let text: String; let sub: String?; let t_in: Double; let t_out: Double }
struct Props: Decodable {
  let fps: Int; let width: Int; let height: Int; let durationInFrames: Int; let items: [Item]; let titles: [Title]
  let pairGap: Int; let fadeOutFrames: Int; let titleFont: String?
}

let args = CommandLine.arguments
guard args.count == 4 || args.count == 5 else {
  FileHandle.standardError.write("uso: render <props.json> <carpeta> <salida.mp4> [calidad]\n".data(using: .utf8)!); exit(2)
}
let quality = args.count == 5 ? Double(args[4])! : 0.7
let props = try JSONDecoder().decode(Props.self, from: Data(contentsOf: URL(fileURLWithPath: args[1])))
let pub = URL(fileURLWithPath: args[2])
let out = URL(fileURLWithPath: args[3])
let W = Double(props.width), H = Double(props.height), fps = props.fps
let frameRect = CGRect(x: 0, y: 0, width: W, height: H)
let srgb = CGColorSpace(name: CGColorSpace.sRGB)!

// sRGB sin linealizar: las mezclas (fundidos, opacidades, brillo) se hacen como en el navegador
let ctx = CIContext(mtlDevice: MTLCreateSystemDefaultDevice()!, options: [
  .cacheIntermediates: false, .workingColorSpace: srgb, .outputColorSpace: srgb])

// ---- fx/fx.ts y fx/motion.ts ----
func clamp(_ v: Double) -> Double { min(1, max(0, v)) }
func easeInOutSine(_ t: Double) -> Double { -(cos(Double.pi * t) - 1) / 2 }
func easeOutCubic(_ t: Double) -> Double { 1 - pow(1 - t, 3) }
func easeOutExpo(_ t: Double) -> Double { t == 1 ? 1 : 1 - pow(2, -10 * t) }
func easeInOutCubic(_ t: Double) -> Double { t < 0.5 ? 4 * t * t * t : 1 - pow(-2 * t + 2, 3) / 2 }
func crossfadeOpacity(_ f: Double, _ len: Int) -> Double { easeInOutSine(clamp(f / Double(max(1, len)))) }
func dipOverlay(_ fromCut: Double, _ len: Int) -> Double { easeInOutSine(clamp(1 - abs(fromCut) / max(1, Double(len) / 2))) }
func whipOffset(_ f: Double, _ len: Int) -> Double { f >= Double(len) ? 0 : W * (1 - easeOutExpo(clamp(f / Double(max(1, len))))) }
func fadeToBlack(_ f: Double, _ len: Int) -> Double { 1 - cos(Double.pi / 2 * clamp(f / Double(max(1, len)))) }
func cardOpacity(_ f: Int, _ total: Int, _ fadeIn: Int, _ fadeOut: Int) -> Double {
  let up = fadeIn > 0 ? clamp(Double(f) / Double(fadeIn)) : 1
  let down = fadeOut > 0 ? clamp(Double(total - 1 - f) / Double(fadeOut)) : 1
  return min(up, down)
}
func punchScale(_ f: Int) -> Double {
  let total = Int((6 * Double(fps) / 30).rounded())
  if f <= 0 || f >= total { return 1 }
  let peak = Double(total) / 3, amp = 0.06, x = Double(f)
  if x <= peak { return 1 + amp * easeOutExpo(x / peak) * 0.999 }
  return 1 + amp * 0.999 * (1 - easeOutCubic((x - peak) / (Double(total) - peak)))
}
func flashOpacity(_ f: Int) -> Double { f < 0 || f >= 5 ? 0 : 0.55 * (1 - easeOutCubic(Double(f) / 5)) }
func shotProgress(_ f: Int, _ frames: Int) -> Double { frames > 1 ? Double(f) / Double(frames - 1) : 0 }
typealias Layer = (scale: Double, x: Double, y: Double)
func camera(_ p: Double, _ m: Motion) -> Layer {
  let s0 = m.start ?? [0.5, 0.5, 1], s1 = m.end ?? s0, e = easeInOutSine(clamp(p))
  let (cx, cy, w) = (s0[0] + (s1[0] - s0[0]) * e, s0[1] + (s1[1] - s0[1]) * e, s0[2] + (s1[2] - s0[2]) * e)
  let scale = 1 / w
  return (scale, W / 2 - cx * W * scale, H / 2 - cy * (W / (m.aspect ?? W / H)) * scale)
}
func backdrop(_ p: Double, _ m: Motion, pad: Double) -> Layer {
  let h = W / (m.aspect ?? W / H)
  let scale = max((W + 2 * pad) / W, (H + 2 * pad) / h) * (1.12 + 0.12 * easeInOutSine(clamp(p)))
  return (scale, (W - W * scale) / 2, (H - h * scale) / 2)
}

// ---- Core Image en las coordenadas del CSS (origen arriba a la izquierda; Core Image lo tiene abajo) ----
func solid(_ r: Double, _ g: Double, _ b: Double) -> CIImage {
  CIImage(color: CIColor(red: r, green: g, blue: b)).cropped(to: frameRect)
}
let black = solid(0, 0, 0)
func withOpacity(_ img: CIImage, _ o: Double) -> CIImage {
  o >= 1 ? img : img.applyingFilter("CIColorMatrix", parameters: ["inputAVector": CIVector(x: 0, y: 0, z: 0, w: o)])
}
/// Una imagen estirada a una caja del CSS: `w`×`h` px con su esquina de arriba a la izquierda en (x, y).
func place(_ img: CIImage, x: Double, y: Double, w: Double, h: Double) -> CIImage {
  let e = img.extent
  return img.transformed(by: CGAffineTransform(translationX: -e.minX, y: -e.minY)
    .concatenating(CGAffineTransform(scaleX: w / e.width, y: h / e.height))
    .concatenating(CGAffineTransform(translationX: x, y: H - y - h)))
}
/// `transform-origin: 0 0; transform: translate(x, y) scale(s)` de una capa de W×h dibujada arriba a la izquierda.
func cssLayer(_ local: CIImage, _ l: Layer) -> CIImage {
  local.transformed(by: CGAffineTransform(translationX: 0, y: -H).concatenating(CGAffineTransform(scaleX: l.scale, y: l.scale))
    .concatenating(CGAffineTransform(translationX: l.x, y: H - l.y)))
}
/// `transform: scale(s)` con el origen en el centro del cuadro.
func scaledAboutCenter(_ img: CIImage, _ s: Double) -> CIImage {
  s == 1 ? img : img.transformed(by: CGAffineTransform(translationX: -W / 2, y: -H / 2)
    .concatenating(CGAffineTransform(scaleX: s, y: s)).concatenating(CGAffineTransform(translationX: W / 2, y: H / 2)))
}

var images: [String: CIImage] = [:]
func image(_ file: String) -> CIImage {
  if let i = images[file] { return i }
  guard let i = CIImage(contentsOf: pub.appendingPathComponent(file)) else { fatalError("no se puede leer \(file)") }
  images[file] = i
  return i
}

/// Un clip, decodificado por hardware, con el fotograma que enseña cada instante: el último que ya ha empezado, como
/// el navegador (los fotogramas se piden por tiempo, no se cuentan). Pasado el final, el último.
final class Clip {
  let reader: AVAssetReader; let output: AVAssetReaderTrackOutput
  var shown: CIImage?; var next: (CMTime, CIImage)?
  init(_ url: URL, from t: Double) async throws {
    let asset = AVURLAsset(url: url)
    let track = try await asset.loadTracks(withMediaType: .video)[0]
    reader = try AVAssetReader(asset: asset)
    // un poco antes: el fotograma que ya se ve en `t` puede haber empezado antes
    reader.timeRange = CMTimeRange(start: CMTime(seconds: max(0, t - 0.5), preferredTimescale: 600), duration: .positiveInfinity)
    output = AVAssetReaderTrackOutput(track: track, outputSettings: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange])
    output.alwaysCopiesSampleData = false
    reader.add(output)
    reader.startReading()
  }
  private func read() -> (CMTime, CIImage)? {
    guard let s = output.copyNextSampleBuffer(), let pb = CMSampleBufferGetImageBuffer(s) else { return nil }
    // como Chrome: los valores del clip tal cual, sin convertir su curva
    return (CMSampleBufferGetPresentationTimeStamp(s), CIImage(cvPixelBuffer: pb, options: [.colorSpace: srgb]))
  }
  func at(_ t: Double) -> CIImage? {
    let limit = CMTime(seconds: t + 1e-4, preferredTimescale: 600_000)
    while true {
      if next == nil { next = read() }
      guard let (pts, img) = next, CMTimeCompare(pts, limit) <= 0 else { break }
      shown = img; next = nil
    }
    if shown == nil, let (_, img) = next { shown = img }
    return shown
  }
}
var clips: [Int: Clip] = [:]
var pairClips: [Int: Clip] = [:]  // los vídeos de los pares: 2 × plano + lado

// ---- planos (shots/*.tsx) ----
func photoShot(_ it: Item, _ k: Int) -> CIImage {  // shots/PhotoShot.tsx
  let img = image(it.file!), m = it.motion
  let p = shotProgress(k, it.durationInFrames + it.extend), h = W / (m.aspect ?? W / H)
  let local = place(img, x: 0, y: 0, w: W, h: h)
  var out = black
  if m.fit == "contain" {  // debajo, ella misma llenando el cuadro, desenfocada, más oscura y algo más saturada
    let blur = (40 * min(W, H) / 1080).rounded()
    let back = local.clampedToExtent().applyingGaussianBlur(sigma: blur).cropped(to: local.extent)
      .applyingFilter("CIColorMatrix", parameters: ["inputRVector": CIVector(x: 0.62, y: 0, z: 0, w: 0),
                                                    "inputGVector": CIVector(x: 0, y: 0.62, z: 0, w: 0),
                                                    "inputBVector": CIVector(x: 0, y: 0, z: 0.62, w: 0)])
      .applyingFilter("CIColorControls", parameters: [kCIInputSaturationKey: 1.25])
    out = cssLayer(back, backdrop(p, m, pad: 3 * blur)).composited(over: out)
  }
  return cssLayer(local, camera(p, m)).composited(over: out)
}
@MainActor func pairShot(_ i: Int, _ it: Item, _ k: Int) async throws -> CIImage {  // shots/PairShot.tsx
  let m = it.motion  // fx/motion.ts:kenBurns, siempre centrado (PairShot fuerza pan: center)
  let from = m.from ?? 1, to = m.to ?? 1.08
  let scale = m.type != "kenburns" ? 1 : from + (to - from) * easeInOutCubic(clamp(shotProgress(k, it.durationInFrames + it.extend)))
  // lado a lado; en un montaje vertical, una mitad encima de la otra (la primera, arriba)
  let gap = Double(props.pairGap), tall = H > W
  let (hw, hh) = tall ? (W, (H - gap) / 2) : ((W - gap) / 2, H)
  var out = solid(11 / 255, 11 / 255, 11 / 255)
  for (side, file, x0, y0) in [(0, it.file!, 0.0, 0.0), (1, it.pair_file!, tall ? 0 : hw + gap, tall ? hh + gap : 0)] {
    let img: CIImage, zoom: Double
    if it.sides?[side] == "video" {  // como un plano de vídeo (ClipShot), sin moverse: su intermedio ya va a la mitad
      let t = Double(k) / Double(fps), key = 2 * i + side
      if pairClips[key] == nil { pairClips[key] = try await Clip(pub.appendingPathComponent(file), from: t) }
      guard let got = pairClips[key]!.at(t) else { continue }
      img = got; zoom = 1
    } else {
      img = image(file); zoom = scale
    }
    let s = max(hw / img.extent.width, hh / img.extent.height) * zoom  // object-fit: cover, y scale() desde el centro
    let (w, h) = (img.extent.width * s, img.extent.height * s)
    out = place(img, x: x0 + (hw - w) / 2, y: y0 + (hh - h) / 2, w: w, h: h)
      .cropped(to: CGRect(x: x0, y: H - y0 - hh, width: hw, height: hh)).composited(over: out)
  }
  return out
}

// ---- texto: Core Text, con la caja de línea del CSS (la línea mide line-height; la letra va centrada en ella) ----
struct Line { let line: CTLine; let width: Double }
/// Parte `text` en líneas de como mucho `maxWidth` por los espacios, como el navegador (`white-space: normal`: los
/// saltos de línea y los espacios seguidos son un espacio).
func lines(_ text: String, _ attrs: [NSAttributedString.Key: Any], maxWidth: Double) -> [Line] {
  let plain = text.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
  let s = NSAttributedString(string: plain, attributes: attrs)
  let ts = CTTypesetterCreateWithAttributedString(s)
  var out: [Line] = [], start = 0
  let n = s.length
  while start < n {
    let count = CTTypesetterSuggestLineBreak(ts, start, maxWidth)
    var end = start + max(1, count)
    let line = CTTypesetterCreateLine(ts, CFRange(location: start, length: end - start))
    let trailing = CTLineGetTrailingWhitespaceWidth(line)
    out.append(Line(line: line, width: CTLineGetTypographicBounds(line, nil, nil, nil) - trailing))
    while end < n, (plain as NSString).character(at: end) == 32 { end += 1 }
    start = end
  }
  return out
}
func ctFont(_ font: NSFont) -> CTFont { font as CTFont }
/// Dibuja en un lienzo transparente del tamaño del cuadro (Core Graphics: origen abajo).
func canvas(_ draw: (CGContext) -> Void) -> CIImage {
  let cg = CGContext(data: nil, width: Int(W), height: Int(H), bitsPerComponent: 8, bytesPerRow: 0, space: srgb,
                     bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  NSGraphicsContext.current = NSGraphicsContext(cgContext: cg, flipped: false)
  draw(cg)
  NSGraphicsContext.current = nil
  return CIImage(cgImage: cg.makeImage()!)
}
/// La línea base de una línea de CSS de alto `lineHeight` cuya caja empieza en `top` (desde arriba): media interlínea
/// por encima, y la letra (ascendente + descendente, en px enteros como los redondea Chrome) centrada.
func baseline(top: Double, lineHeight: Double, _ font: NSFont) -> Double {
  let (a, d) = (font.ascender.rounded(), (-font.descender).rounded())
  return H - (top + (lineHeight - a - d) / 2 + a)
}
/// El espaciado que Core Text añade por su cuenta según el tamaño (la tabla `trak` de la fuente, pista normal), en px
/// por letra. Chrome da forma al texto con HarfBuzz, que no lo aplica: se resta del espaciado del CSS. En SF Pro a 31 px
/// son +0,40 px por letra (4 px en un rótulo corto); Georgia no tiene la tabla.
func autoTracking(_ font: NSFont) -> Double {
  let ct = font as CTFont
  guard let table = CTFontCopyTable(ct, CTFontTableTag(kCTFontTableTrak), []) else { return 0 }
  let b = [UInt8](table as Data)
  func u16(_ o: Int) -> Int { Int(b[o]) << 8 | Int(b[o + 1]) }
  func fixed(_ o: Int) -> Double { Double(Int32(bitPattern: UInt32(u16(o) << 16 | u16(o + 2)))) / 65536 }
  let horiz = u16(6)
  guard horiz > 0 else { return 0 }
  let nTracks = u16(horiz), nSizes = u16(horiz + 2), sizeTable = u16(horiz + 4) << 16 | u16(horiz + 6)
  guard let entry = (0..<nTracks).map({ horiz + 8 + 8 * $0 }).first(where: { fixed($0) == 0 }) else { return 0 }
  let sizes = (0..<nSizes).map { fixed(sizeTable + 4 * $0) }
  let values = (0..<nSizes).map { Double(Int16(bitPattern: UInt16(u16(u16(entry + 6) + 2 * $0)))) }
  let pt = Double(CTFontGetSize(ct))
  var units = pt <= sizes[0] ? values[0] : values[nSizes - 1]
  for k in 1..<nSizes where pt > sizes[k - 1] && pt <= sizes[k] {
    units = values[k - 1] + (values[k] - values[k - 1]) * (pt - sizes[k - 1]) / (sizes[k] - sizes[k - 1])
  }
  return units / Double(CTFontGetUnitsPerEm(ct)) * pt
}

/// fx/TextCard.tsx: Georgia blanca centrada sobre negro, al 5 % del alto, interlínea 1,3, espaciado 0,02 em, a lo
/// ancho del 80 % como mucho.
var cardLayers: [String: CIImage] = [:]
func cardLayer(_ text: String) -> CIImage {
  if let c = cardLayers[text] { return c }
  let font = NSFont(name: "Georgia", size: min(W, H) * 0.05)!  // fx/TextCard.tsx `cardSize`: del lado corto
  let attrs: [NSAttributedString.Key: Any] = [.font: font, .kern: 0.02 * font.pointSize - autoTracking(font),
                                              .foregroundColor: NSColor(srgbRed: 1, green: 1, blue: 1, alpha: 1)]
  let ls = lines(text, attrs, maxWidth: W * 0.8)
  let lh = font.pointSize * 1.3
  let img = canvas { cg in
    let top = (H - lh * Double(ls.count)) / 2
    for (i, l) in ls.enumerated() {
      cg.textPosition = CGPoint(x: (W - l.width) / 2, y: baseline(top: top + lh * Double(i), lineHeight: lh, font))
      CTLineDraw(l.line, cg)
    }
  }
  cardLayers[text] = img
  return img
}

/// fx/TitleCard.tsx: SF Pro (el archivo de la fuente del sistema, como el render de Remotion), semibold, abajo a la
/// izquierda, con su sombra; la sub en mayúsculas, medium, espaciada.
func sfPro(_ size: Double, weight: Double) -> NSFont {
  let file = props.titleFont.map { pub.appendingPathComponent($0) } ?? URL(fileURLWithPath: "/System/Library/Fonts/SFNS.ttf")
  let desc = (CTFontManagerCreateFontDescriptorsFromURL(file as CFURL) as! [CTFontDescriptor])[0]
  let tags: [NSNumber: Double] = [NSNumber(value: 0x7767_6874): weight, NSNumber(value: 0x6F70_737A): size]  // wght, opsz
  let v = CTFontDescriptorCreateCopyWithAttributes(desc, [kCTFontVariationAttribute: tags] as CFDictionary)
  return CTFontCreateWithFontDescriptor(v, size, nil) as NSFont
}
var titleLayers: [Int: CIImage] = [:]
func titleLayer(_ t: Title) -> CIImage {
  // fx.ts `titleStyle`: el texto, a escala del lado corto; en vertical, por encima del pie de Instagram (20 %)
  let unit = min(W, H)
  let big = sfPro(unit * 0.058, weight: 600), small = sfPro(unit * 0.022, weight: 500)
  let left = (W * 0.06).rounded(), bottom = (H * (H > W ? 0.2 : 0.08)).rounded()
  return canvas { cg in
    // text-shadow: 0 1px 12px rgba(0,0,0,0.35)
    cg.setShadow(offset: CGSize(width: 0, height: -1), blur: 12, color: CGColor(srgbRed: 0, green: 0, blue: 0, alpha: 0.35))
    var y = H - bottom  // el borde de abajo del bloque, desde arriba; se sube línea a línea
    /// `lineHeight` nil: «normal», ascendente + descendente + interlineado de la fuente.
    func line(_ s: String, _ font: NSFont, lineHeight: Double?, spacing: Double, alpha: Double) {
      let lh = lineHeight ?? font.ascender.rounded() + (-font.descender).rounded() + font.leading.rounded()
      y -= lh
      let attrs: [NSAttributedString.Key: Any] = [.font: font, .kern: spacing * font.pointSize - autoTracking(font),
                                                  .foregroundColor: NSColor(srgbRed: 1, green: 1, blue: 1, alpha: alpha)]
      cg.textPosition = CGPoint(x: left, y: baseline(top: y, lineHeight: lh, font))
      CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: s, attributes: attrs)), cg)
    }
    if let sub = t.sub {
      line(sub.uppercased(), small, lineHeight: nil, spacing: 0.18, alpha: 0.85)
      y -= unit * 0.012
    }
    line(t.text, big, lineHeight: big.pointSize * 1.05, spacing: -0.01, alpha: 1)
  }
}
func title(_ i: Int, _ t: Title, _ f: Int, _ dur: Int) -> CIImage {
  if titleLayers[i] == nil { titleLayers[i] = titleLayer(t) }
  let inP = easeOutCubic(clamp(Double(f) / 15)), outP = clamp(Double(dur - 1 - f) / 10), o = min(inP, outP)
  let g = CIFilter.linearGradient()
  g.point0 = CGPoint(x: 0, y: 0); g.color0 = CIColor(red: 0, green: 0, blue: 0, alpha: 0.35 * o)
  g.point1 = CGPoint(x: 0, y: 0.35 * H); g.color1 = CIColor(red: 0, green: 0, blue: 0, alpha: 0)
  let grad = (g.outputImage ?? CIImage.empty()).cropped(to: frameRect)  // del todo transparente, Core Image da nil
  let text = withOpacity(titleLayers[i]!.transformed(by: CGAffineTransform(translationX: 0, y: -(1 - inP) * min(W, H) * 0.02)), o)
  return text.composited(over: grad)
}

// ---- el montaje (Montage.tsx) ----
@MainActor func shot(_ i: Int, _ it: Item, _ k: Int) async throws -> CIImage {
  switch it.kind {
  case "video":
    let t = Double(k) / Double(fps)
    if clips[i] == nil { clips[i] = try await Clip(pub.appendingPathComponent(it.file!), from: t) }
    guard let img = clips[i]!.at(t) else { return black }
    // shots/ClipShot.tsx: object-fit cover (los intermedios ya vienen al tamaño del cuadro)
    let e = img.extent, sc = max(W / e.width, H / e.height)
    return place(img, x: (W - e.width * sc) / 2, y: (H - e.height * sc) / 2, w: e.width * sc, h: e.height * sc)
  case "photo": return photoShot(it, k)
  case "pair": return try await pairShot(i, it, k)
  case "card":
    guard let c = it.card else { return black }
    return withOpacity(cardLayer(c.text), cardOpacity(k, it.durationInFrames, it.fadeIn ?? 0, it.fadeOut ?? 0))
      .composited(over: black)
  default: return black
  }
}

@MainActor func frame(_ f: Int) async throws -> CIImage {
  var out = black
  for (i, it) in props.items.enumerated() {
    let end = it.from + it.durationInFrames + it.extend
    if f >= end, clips[i] != nil { clips[i] = nil }  // acabado: suelta su decodificador
    if f >= end, it.sides != nil { pairClips[2 * i] = nil; pairClips[2 * i + 1] = nil }
    guard f >= it.from && f < end else { continue }
    let k = f - it.from
    var s = try await shot(i, it, k)
    if it.accent == "punch" { s = scaledAboutCenter(s, punchScale(k)) }
    s = s.cropped(to: frameRect)
    if it.accent == "flash" { s = withOpacity(solid(1, 1, 1), flashOpacity(k)).composited(over: s) }
    if it.from > 0 && it.transition_in == "crossfade" { s = withOpacity(s, crossfadeOpacity(Double(k), it.transitionFrames)) }
    if it.from > 0 && it.transition_in == "whip" {  // entra desde la derecha y frena, desenfocado mientras corre
      let x = whipOffset(Double(k), it.transitionFrames)
      let blur = min(40, abs(whipOffset(Double(k + 1), it.transitionFrames) - x) / 6)
      if blur > 0.5 { s = s.applyingGaussianBlur(sigma: blur) }
      s = s.transformed(by: CGAffineTransform(translationX: x, y: 0))
    }
    out = s.composited(over: out)
  }
  for it in props.items {
    if it.transition_in == "dip" {
      let len = it.transitionFrames, centered = it.from > 0
      let start = centered ? it.from - len / 2 : 0, dur = centered ? len : len / 2
      if f >= start && f < start + dur {
        out = withOpacity(black, dipOverlay(Double(centered ? f - start - len / 2 : f - start), len)).composited(over: out)
      }
    }
    if let fb = it.fadeBlack, fb > 0 {
      let start = it.from + it.durationInFrames - fb
      if f >= start && f < start + fb { out = withOpacity(black, fadeToBlack(Double(f - start), fb)).composited(over: out) }
    }
  }
  for (i, t) in props.titles.enumerated() {
    let start = Int((t.t_in * Double(fps)).rounded()), dur = max(1, Int(((t.t_out - t.t_in) * Double(fps)).rounded()))
    if f >= start && f < start + dur { out = title(i, t, f - start, dur).composited(over: out) }
  }
  let fo = props.fadeOutFrames, foStart = props.durationInFrames - fo
  if fo > 0 && f >= foStart { out = withOpacity(black, crossfadeOpacity(Double(f - foStart + 1), fo)).composited(over: out) }
  return out.cropped(to: frameRect)
}

try? FileManager.default.removeItem(at: out)
let writer = try AVAssetWriter(outputURL: out, fileType: .mp4)
let input = AVAssetWriterInput(mediaType: .video, outputSettings: [
  AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: props.width, AVVideoHeightKey: props.height,
  // el códec recibe YUV ya hecho (abajo); las etiquetas finales, las de Remotion, las pone tm al mezclar
  AVVideoColorPropertiesKey: [AVVideoColorPrimariesKey: AVVideoColorPrimaries_SMPTE_C,
                              AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2,
                              AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_601_4],
  // calidad constante, como el crf de Remotion: más bits a los planos con más detalle (`tm.native.QUALITY`)
  AVVideoCompressionPropertiesKey: [AVVideoQualityKey: quality,
                                    AVVideoProfileLevelKey: AVVideoProfileLevelH264HighAutoLevel],
])
input.expectsMediaDataInRealTime = false
let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [
  kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange,
  kCVPixelBufferWidthKey as String: props.width,
  kCVPixelBufferHeightKey as String: props.height, kCVPixelBufferMetalCompatibilityKey as String: true,
])
writer.add(input)
guard writer.startWriting() else { fatalError("no se puede escribir \(out.path): \(String(describing: writer.error))") }
writer.startSession(atSourceTime: .zero)

let total = props.durationInFrames
for f in 0..<total {
  let img = try await frame(f)
  while !input.isReadyForMoreMediaData { usleep(500) }
  var pb: CVPixelBuffer?
  CVPixelBufferPoolCreatePixelBuffer(nil, adaptor.pixelBufferPool!, &pb)
  // de RGB a YUV aquí, con la matriz BT.601 de Remotion (ffmpeg sin opciones de color): el codificador de Apple, con
  // RGB, convierte siempre con la BT.709 y los colores saturados se van hasta 20 niveles. Los valores sRGB, tal cual,
  // como la captura de Chrome.
  CVBufferSetAttachment(pb!, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_601_4, .shouldPropagate)
  ctx.render(img, to: pb!, bounds: frameRect, colorSpace: srgb)
  adaptor.append(pb!, withPresentationTime: CMTime(value: CMTimeValue(f), timescale: CMTimeScale(fps)))
  if (f + 1) % 15 == 0 || f + 1 == total { print("Rendered \(f + 1)/\(total)"); fflush(stdout) }
}
input.markAsFinished()
await writer.finishWriting()
guard writer.status == .completed else { fatalError("el vídeo no se cerró: \(String(describing: writer.error))") }
