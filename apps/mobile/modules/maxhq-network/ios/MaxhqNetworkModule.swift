// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Max Boksem

// Whether iOS lets the app reach an address on the local network. With
// Local Network off for the app, a connection to such an address fails
// as if nothing answered, so the device page couldn't tell you to turn it
// on. The app's core dials with plain sockets, which don't say why, so
// this asks the Network framework: a path to the address that iOS turns
// down for local network privacy says so in its unsatisfied reason. The
// connection is canceled at the first answer, before it sends anything
// that matters, and the ask gives up after a few seconds.

import ExpoModulesCore
import Foundation
import Network

public class MaxhqNetworkModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MaxhqNetwork")

    // "allowed", "denied", or "unknown" when the path doesn't say.
    AsyncFunction("localNetwork") { (host: String, port: Int, promise: Promise) in
      LocalNetworkAsk.run(host: host, port: port) { answer in
        promise.resolve(answer)
      }
    }
  }
}

/// One ask about one address. Every handler runs on the ask's own queue,
/// so the first answer is the only one.
private final class LocalNetworkAsk {
  private static let giveUpAfter: TimeInterval = 3

  private let connection: NWConnection
  private let queue = DispatchQueue(label: "dev.maxhq.local-network")
  private let done: (String) -> Void
  private var answered = false

  private init(connection: NWConnection, done: @escaping (String) -> Void) {
    self.connection = connection
    self.done = done
  }

  static func run(host: String, port: Int, done: @escaping (String) -> Void) {
    guard let port = NWEndpoint.Port(rawValue: UInt16(clamping: max(port, 0))), port != 0 else {
      done("unknown")
      return
    }
    let connection = NWConnection(host: NWEndpoint.Host(host), port: port, using: .tcp)
    LocalNetworkAsk(connection: connection, done: done).start()
  }

  private func start() {
    // The handlers keep the ask until it answers and cancels them.
    connection.pathUpdateHandler = { path in
      self.read(path)
    }
    connection.stateUpdateHandler = { state in
      switch state {
      case .ready:
        self.answer("allowed")
      case .waiting, .failed:
        if let path = self.connection.currentPath { self.read(path) }
        if case .failed = state { self.answer("unknown") }
      default:
        break
      }
    }
    connection.start(queue: queue)
    queue.asyncAfter(deadline: .now() + Self.giveUpAfter) {
      self.answer("unknown")
    }
  }

  /// A path iOS allows is all the ask needs; one it turns down for local
  /// network privacy says so.
  private func read(_ path: NWPath) {
    if path.status == .satisfied {
      answer("allowed")
    } else if path.unsatisfiedReason == .localNetworkDenied {
      answer("denied")
    }
  }

  private func answer(_ value: String) {
    guard !answered else { return }
    answered = true
    connection.pathUpdateHandler = nil
    connection.stateUpdateHandler = nil
    connection.cancel()
    done(value)
  }
}
