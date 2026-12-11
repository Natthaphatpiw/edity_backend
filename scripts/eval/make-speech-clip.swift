// Lays a voice recording over the start of a silent clip, so the eval has footage with speech.
//   swiftc -O make-speech-clip.swift -o /tmp/make-speech-clip
//   /tmp/make-speech-clip <silent video> <voice.wav> <out.mp4>
// The voice comes from macOS `say` (see docs/AI.md); the video can be any clip at least as long.
import AVFoundation

let a = CommandLine.arguments
guard a.count == 4 else { print("usage: make-speech-clip <video> <voice.wav> <out.mp4>"); exit(2) }
let video = AVURLAsset(url: URL(fileURLWithPath: a[1]))
let voice = AVURLAsset(url: URL(fileURLWithPath: a[2]))
let out = URL(fileURLWithPath: a[3])
try? FileManager.default.removeItem(at: out)

let comp = AVMutableComposition()
let range = CMTimeRange(start: .zero, duration: voice.duration)
guard let srcV = video.tracks(withMediaType: .video).first, let srcA = voice.tracks(withMediaType: .audio).first,
      let v = comp.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid),
      let s = comp.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
else { print("missing a video or audio track"); exit(1) }
try v.insertTimeRange(range, of: srcV, at: .zero)
v.preferredTransform = srcV.preferredTransform
try s.insertTimeRange(range, of: srcA, at: .zero)

guard let ex = AVAssetExportSession(asset: comp, presetName: AVAssetExportPresetMediumQuality) else { print("no export session"); exit(1) }
ex.outputURL = out
ex.outputFileType = .mp4
let done = DispatchSemaphore(value: 0)
ex.exportAsynchronously { done.signal() }
done.wait()
if ex.status == .completed { print("wrote \(out.path)") } else { print("failed: \(String(describing: ex.error))"); exit(1) }
