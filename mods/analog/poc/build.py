#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Build the standalone Tinkerglass FM_S8 video viewer."""

import argparse
from pathlib import Path
import subprocess
import sys

POC = Path(__file__).resolve().parent
VIEW = POC.parent / "view"
ROOT = POC.parents[2]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--ndk", type=Path, metavar="ROOT",
                        help="Build for Android arm64 using this NDK instead of host cc")
    args = parser.parse_args()

    cc = "cc"
    sources = [POC / "main.c", VIEW / "fm_video.c", VIEW / "picture.c",
               VIEW / "fm_cvbs_demod.c"]
    flags = ["-O3", "-std=gnu11", "-Wall", "-Wextra", "-DCVBS_OUT_YUV", "-I", VIEW]
    libs = ["-lm"]
    if args.ndk:
        host = {"linux": "linux-x86_64", "darwin": "darwin-x86_64",
                "win32": "windows-x86_64"}.get(sys.platform)
        if not host:
            parser.error(f"Unsupported NDK host platform: {sys.platform}")
        bindir = args.ndk / "toolchains" / "llvm" / "prebuilt" / host / "bin"
        cc = bindir / ("clang.exe" if sys.platform == "win32" else "clang")
        if not cc.is_file():
            parser.error(f"NDK compiler not found: {cc}")
        sources += [VIEW / "screen.c", VIEW / "quickkey.c"]
        flags += ["--target=aarch64-linux-android28", "-fPIE", "-pie", "-pthread",
                  "-ffunction-sections", "-fdata-sections", "-Wl,--gc-sections",
                  "-I", ROOT / "device" / "sdk", "-I", ROOT / "device" / "runtime" / "common",
                  "-I", POC.parent / "gen"]
        libs += ["-ldl"]

    name = "analog-view-arm64" if args.ndk else "analog-view-host"
    output = ROOT / "out" / "n3-poc" / name
    output.parent.mkdir(parents=True, exist_ok=True)
    command = [cc, *flags, *sources, *libs, "-o", output]
    subprocess.run([str(arg) for arg in command], check=True)
    print(output)


if __name__ == "__main__":
    main()
