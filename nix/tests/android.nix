# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Max Boksem

# Boots a NixOS VM with services.maxd.android on and checks what maxd's
# unit gets: Node and a JDK first on PATH, JAVA_HOME, the kvm group, the
# emulator's libraries through nix-ld, and /bin/ps. A stand-in maxd
# records what it sees, so the test builds no Rust. A program built the
# way Google's emulator is, with the usual loader, no RPATH and the same
# libraries, stands in for the emulator. The VM has no network and no
# SDK.
{ lib, ... }:

let
  # The libraries the emulator, its Qt and its QEMU need that nix-ld's
  # default set lacks, by the names Google's builds ask for.
  needs = [
    "libX11.so.6"
    "libxcb.so.1"
    "libXext.so.6"
    "libXi.so.6"
    "libxkbfile.so.1"
    "libSM.so.6"
    "libICE.so.6"
    "libgbm.so.1"
    "libdrm.so.2"
    "libpng16.so.16"
    "libexpat.so.1"
    "libdbus-1.so.3"
    "libbsd.so.0"
    "libpulse.so.0"
    "libnss3.so"
    "libnssutil3.so"
    "libsmime3.so"
    "libplds4.so"
    "libplc4.so"
    "libnspr4.so"
  ];
in
{
  name = "maxd-android";

  nodes.machine =
    { config, pkgs, ... }:
    let
      android = config.services.maxd.android;
      libs = pkgs.symlinkJoin {
        name = "emulator-libs";
        paths = map lib.getLib android.libraries;
      };
      loader =
        "/${pkgs.stdenv.hostPlatform.libDir}/"
        + baseNameOf (toString pkgs.stdenv.cc.bintools.dynamicLinker);

      # Links every library above and keeps each one, then points at the
      # usual loader with no RPATH, as a build for other Linux does.
      emulator = pkgs.runCommandCC "fake-emulator" { nativeBuildInputs = [ pkgs.patchelf ]; } ''
        echo 'int main(void) { return 0; }' > main.c
        $CC main.c -o $out -L${libs}/lib -Wl,--no-as-needed -Wl,--allow-shlib-undefined \
          ${lib.concatMapStringsSep " " (name: "-l:${name}") needs}
        patchelf --remove-rpath --set-interpreter ${loader} $out
      '';

      # `maxd run`: writes what it finds to the runtime folder, then stays
      # up like the daemon.
      maxd = pkgs.writeShellApplication {
        name = "maxd";
        text = ''
          out="$XDG_RUNTIME_DIR/maxd-android"
          mkdir -p "$out"
          env > "$out/env"
          node --version > "$out/node" 2>&1 || true
          java -version > "$out/java" 2>&1 || true
          "''${JAVA_HOME:-/unset}/bin/java" -version > "$out/java-home" 2>&1 || true
          if ${emulator}; then echo ok; else echo "failed: $?"; fi > "$out/emulator" 2>&1
          touch "$out/done"
          exec sleep infinity
        '';
      };
    in
    {
      imports = [ ../module.nix ];

      users.users.dev = {
        isNormalUser = true;
        uid = 1000;
      };

      services.maxd = {
        enable = true;
        user = "dev";
        package = maxd;
        android.enable = true;
      };
    };

  testScript =
    { nodes, ... }:
    let
      android = nodes.machine.services.maxd.android;
    in
    ''
      import re

      machine.wait_for_unit("multi-user.target")
      machine.wait_for_unit("user@1000.service")
      machine.wait_for_file("/run/user/1000/maxd-android/done")

      def seen(name):
          return machine.succeed(f"cat /run/user/1000/maxd-android/{name}")

      def major(text):
          found = re.search(r'v?(\d+)\.', text)
          assert found, text
          return int(found.group(1))

      env = dict(line.split("=", 1) for line in seen("env").splitlines() if "=" in line)

      with subtest("Node and the JDK come first on maxd's PATH"):
          path = env["PATH"].split(":")
          assert path[:2] == ["${android.nodejs}/bin", "${android.jdk}/bin"], path
          assert major(seen("node")) >= 22, seen("node")
          assert major(seen("java")) >= 17, seen("java")

      with subtest("JAVA_HOME names a Java that runs"):
          assert env["JAVA_HOME"] == "${android.jdk.home}", env["JAVA_HOME"]
          assert major(seen("java-home")) >= 17, seen("java-home")

      with subtest("a program built for other Linux finds the emulator's libraries"):
          assert seen("emulator").strip() == "ok", seen("emulator")

      with subtest("the user is in the kvm group"):
          machine.succeed("id -nG dev | tr ' ' '\\n' | grep -qx kvm")

      with subtest("/bin/ps reads a process's start time and command line"):
          # agent-device runs it by that path, as the user, to mark a log
          # stream as its own.
          for field in ["lstart", "command"]:
              out = machine.succeed(f"runuser -u dev -- /bin/ps -p 1 -o {field}=")
              assert out.strip(), field
    '';
}
