// sdr_export: HDR (HLG/PQ) → SDR BT.709 con el tone mapping de AVFoundation (el mismo que usa Fotos).
// Uso: sdr_export <entrada> <salida.mov> [inicio_s] [duracion_s]
// Solo la imagen y el sonido: un vídeo en modo Cine del iPhone lleva también una pista de vídeo de profundidad
// («dish») y otras de metadatos, que AVFoundation no decodifica como imagen («Cannot Decode» si entran en la
// composición).
import AVFoundation
import Foundation

let args = CommandLine.arguments
guard args.count >= 3 else {
    FileHandle.standardError.write("uso: sdr_export <entrada> <salida.mov> [inicio_s] [duracion_s]\n".data(using: .utf8)!)
    exit(2)
}
let src = URL(fileURLWithPath: args[1])
let dst = URL(fileURLWithPath: args[2])
try? FileManager.default.removeItem(at: dst)

let asset = AVURLAsset(url: src)
let sema = DispatchSemaphore(value: 0)
var failure: String?

/// La pista de la imagen: la primera de vídeo que no es de profundidad.
func picture(_ tracks: [AVAssetTrack]) async throws -> AVAssetTrack? {
    let depth: FourCharCode = 0x6469_7368  // 'dish'
    for t in tracks {
        let fds = try await t.load(.formatDescriptions)
        if let fd = fds.first, CMFormatDescriptionGetMediaSubType(fd) == depth { continue }
        return t
    }
    return nil
}

Task {
    do {
        guard let video = try await picture(asset.loadTracks(withMediaType: .video)) else {
            failure = "no hay pista de imagen"; sema.signal(); return
        }
        let whole = CMTimeRange(start: .zero, duration: try await asset.load(.duration))
        let only = AVMutableComposition()
        guard let v = only.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid) else {
            failure = "no se pudo crear la composición"; sema.signal(); return
        }
        let span = try await video.load(.timeRange)
        try v.insertTimeRange(span, of: video, at: span.start)
        v.preferredTransform = try await video.load(.preferredTransform)
        for a in try await asset.loadTracks(withMediaType: .audio) {
            let t = only.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
            let span = try await a.load(.timeRange).intersection(whole)
            try t?.insertTimeRange(span, of: a, at: span.start)
        }
        let composition = try await AVMutableVideoComposition.videoComposition(withPropertiesOf: only)
        // el cuadro, el de la imagen ya girada (un vídeo vertical del iPhone gira con su matriz): la composición no lo
        // deduce de la pista y saldría tumbado en un cuadro horizontal, con media imagen en negro
        let turned = try await video.load(.naturalSize).applying(video.load(.preferredTransform))
        composition.renderSize = CGSize(width: abs(turned.width), height: abs(turned.height))
        composition.colorPrimaries = AVVideoColorPrimaries_ITU_R_709_2
        composition.colorTransferFunction = AVVideoTransferFunction_ITU_R_709_2
        composition.colorYCbCrMatrix = AVVideoYCbCrMatrix_ITU_R_709_2
        guard let export = AVAssetExportSession(asset: only, presetName: AVAssetExportPreset3840x2160) else {
            failure = "no se pudo crear la exportación"; sema.signal(); return
        }
        export.videoComposition = composition
        if args.count >= 5, let start = Double(args[3]), let dur = Double(args[4]) {
            export.timeRange = CMTimeRange(start: CMTime(seconds: start, preferredTimescale: 600),
                                           duration: CMTime(seconds: dur, preferredTimescale: 600))
        }
        try await export.export(to: dst, as: .mov)
    } catch {
        failure = "\(error)"
    }
    sema.signal()
}
sema.wait()
if let failure {
    FileHandle.standardError.write("error: \(failure)\n".data(using: .utf8)!)
    exit(1)
}
