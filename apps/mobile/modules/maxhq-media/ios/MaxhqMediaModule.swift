// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// How long a video you picked runs, and a small picture from near its
// start, so the box shows what you're about to send. The photo picker gives
// neither for a video from the Files app, and no picture for any.

import AVFoundation
import ExpoModulesCore
import UIKit

public class MaxhqMediaModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MaxhqMedia")

    AsyncFunction("videoLook") { (path: String, edge: Double) async throws -> [String: Any] in
      try await videoLook(of: URL(fileURLWithPath: path), edge: edge)
    }
  }
}

/// The length of the video at `url` in milliseconds, and its poster as a
/// `data:` URL, within `edge` pixels either way.
private func videoLook(of url: URL, edge: Double) async throws -> [String: Any] {
  let asset = AVURLAsset(url: url)
  let seconds = try await asset.load(.duration).seconds
  let frames = AVAssetImageGenerator(asset: asset)
  frames.appliesPreferredTrackTransform = true
  frames.maximumSize = CGSize(width: edge, height: edge)
  // The first frame is often black, as a recording starts.
  let time = CMTime(seconds: min(1, seconds / 2), preferredTimescale: 600)
  let frame = try await frames.image(at: time).image
  guard let jpeg = UIImage(cgImage: frame).jpegData(compressionQuality: 0.7) else {
    throw NoPosterException()
  }
  return [
    "length": seconds * 1000,
    "poster": "data:image/jpeg;base64,\(jpeg.base64EncodedString())",
  ]
}

private final class NoPosterException: Exception, @unchecked Sendable {
  override var reason: String { "The video's picture can't be saved." }
}
