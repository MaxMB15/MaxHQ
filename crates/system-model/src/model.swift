// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// The three calls lib.rs makes into Apple's on-device model. Each run has a
// number, so Rust can stop it, and answers exactly once.

import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Hears a run's text, or null when it gave none.
public typealias Done = @convention(c) (UInt, UnsafePointer<CChar>?) -> Void

/// The runs that haven't answered yet.
private final class Runs: @unchecked Sendable {
	static let all = Runs()
	private let lock = NSLock()
	private var tasks: [UInt: Task<Void, Never>] = [:]

	func start(_ run: UInt, _ work: @escaping @Sendable () async -> Void) {
		lock.withLock {
			tasks[run] = Task {
				await work()
				self.lock.withLock { self.tasks[run] = nil }
			}
		}
	}

	func stop(_ run: UInt) {
		lock.withLock { tasks[run] }?.cancel()
	}
}

/// Whether the model can run: 0 when it can, 1 when this Mac has none, 2
/// while Apple Intelligence is off, and 3 while macOS still gets it ready.
@_cdecl("maxhq_system_model_state")
public func state() -> Int32 {
	#if canImport(FoundationModels)
	guard #available(macOS 26.0, *) else { return 1 }
	switch SystemLanguageModel.default.availability {
	case .available: return 0
	case .unavailable(.appleIntelligenceNotEnabled): return 2
	case .unavailable(.modelNotReady): return 3
	default: return 1
	}
	#else
	return 1
	#endif
}

/// Goes on from `turns`, a JSON list of roles and texts that ends with the
/// user's, and hands the answer to `done`. With a `seed` of 0 it's the
/// likeliest answer, and any other seed picks another one.
@_cdecl("maxhq_system_model_reply")
public func reply(
	_ run: UInt, _ turns: UnsafePointer<CChar>, _ tokens: Int32, _ seed: UInt64, _ done: @escaping Done
) {
	#if canImport(FoundationModels)
	if #available(macOS 26.0, *) {
		let json = Data(String(cString: turns).utf8)
		Runs.all.start(run) {
			let text = try? await answer(json, Int(tokens), seed)
			if let text { text.withCString { done(run, $0) } } else { done(run, nil) }
		}
		return
	}
	#endif
	done(run, nil)
}

/// Stops a run, which then answers with nothing.
@_cdecl("maxhq_system_model_stop")
public func stop(_ run: UInt) {
	Runs.all.stop(run)
}

#if canImport(FoundationModels)
private struct Turn: Decodable {
	let role: String
	let content: String
}

@available(macOS 26.0, *)
private func answer(_ json: Data, _ tokens: Int, _ seed: UInt64) async throws -> String? {
	let turns = try JSONDecoder().decode([Turn].self, from: json)
	guard let last = turns.last else { return nil }
	let before = turns.dropLast().map { turn -> Transcript.Entry in
		let words = [Transcript.Segment.text(.init(content: turn.content))]
		switch turn.role {
		case "system": return .instructions(.init(segments: words, toolDefinitions: []))
		case "user": return .prompt(.init(segments: words))
		default: return .response(.init(assetIDs: [], segments: words))
		}
	}
	// The text goes to the person who reads it anyway, so the model may
	// work with whatever the agent wrote about.
	let model = SystemLanguageModel(guardrails: .permissiveContentTransformations)
	let session = LanguageModelSession(model: model, transcript: Transcript(entries: before))
	let options = seed == 0
		? GenerationOptions(sampling: .greedy, maximumResponseTokens: tokens)
		: GenerationOptions(
			sampling: .random(top: 20, seed: seed), temperature: 0.7, maximumResponseTokens: tokens)
	let response = try await session.respond(to: last.content, options: options)
	try Task.checkCancellation()
	return response.content
}
#endif
