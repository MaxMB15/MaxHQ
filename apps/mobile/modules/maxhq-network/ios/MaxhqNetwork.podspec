# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

Pod::Spec.new do |s|
  s.name           = 'MaxhqNetwork'
  s.version        = '0.0.0'
  s.summary        = 'Whether iOS lets the app on the local network'
  s.description    = 'Tells whether iOS keeps the app from reaching addresses on the local network'
  s.license        = 'MIT'
  s.author         = 'Max Boksem'
  s.homepage       = 'https://example.com/maxhq'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: 'https://example.com/maxhq.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }
end
