// Measures one thumbnail image for OpenIQ's thumbnail score. Prints JSON.
// Faces and text through Apple's Vision framework; brightness, contrast, saturation and clutter from a 160x90 copy.
// Usage: thumb_analyze <image path>
import Foundation
import Vision
import CoreGraphics
import ImageIO

func fail(_ msg: String) -> Never { FileHandle.standardError.write((msg + "\n").data(using: .utf8)!); exit(1) }

guard CommandLine.arguments.count == 2 else { fail("usage: thumb_analyze <image>") }
let url = URL(fileURLWithPath: CommandLine.arguments[1])
guard let src = CGImageSourceCreateWithURL(url as CFURL, nil), let img = CGImageSourceCreateImageAtIndex(src, 0, nil) else { fail("cannot read image") }

let faceReq = VNDetectFaceRectanglesRequest()
let textReq = VNRecognizeTextRequest()
textReq.recognitionLevel = .accurate
textReq.usesLanguageCorrection = false
do { try VNImageRequestHandler(cgImage: img, options: [:]).perform([faceReq, textReq]) } catch { fail("vision failed: \(error)") }

let faces = (faceReq.results ?? []).map { Double($0.boundingBox.width * $0.boundingBox.height) }
let texts = (textReq.results ?? []).filter { ($0.topCandidates(1).first?.confidence ?? 0) > 0.4 }
let strings = texts.compactMap { $0.topCandidates(1).first?.string }
let textArea = texts.reduce(0.0) { $0 + Double($1.boundingBox.width * $1.boundingBox.height) }
let maxTextHeight = texts.map { Double($0.boundingBox.height) }.max() ?? 0

// pixel statistics on a small copy (what a viewer sees in the feed)
let W = 160, H = 90
var px = [UInt8](repeating: 0, count: W * H * 4)
guard let ctx = CGContext(data: &px, width: W, height: H, bitsPerComponent: 8, bytesPerRow: W * 4,
                          space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { fail("no context") }
ctx.interpolationQuality = .medium
ctx.draw(img, in: CGRect(x: 0, y: 0, width: W, height: H))
var luma = [Double](repeating: 0, count: W * H)
var satSum = 0.0
for i in 0..<(W * H) {
  let r = Double(px[i*4]) / 255, g = Double(px[i*4+1]) / 255, b = Double(px[i*4+2]) / 255
  luma[i] = 0.2126 * r + 0.7152 * g + 0.0722 * b
  let mx = max(r, g, b), mn = min(r, g, b)
  satSum += mx > 0 ? (mx - mn) / mx : 0
}
let mean = luma.reduce(0, +) / Double(luma.count)
let std = sqrt(luma.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Double(luma.count))
var edges = 0
for y in 0..<(H - 1) { for x in 0..<(W - 1) {
  let i = y * W + x
  if abs(luma[i] - luma[i + 1]) + abs(luma[i] - luma[i + W]) > 0.18 { edges += 1 }
} }

let out: [String: Any] = [
  "width": img.width, "height": img.height,
  "faces": faces.count, "largestFace": faces.max() ?? 0,
  "textBlocks": texts.count, "text": strings, "words": strings.joined(separator: " ").split(separator: " ").count,
  "textArea": textArea, "maxTextHeight": maxTextHeight,
  "brightness": mean, "contrast": std, "saturation": satSum / Double(W * H),
  "edgeDensity": Double(edges) / Double((W - 1) * (H - 1)),
]
let data = try! JSONSerialization.data(withJSONObject: out, options: [])
print(String(data: data, encoding: .utf8)!)
