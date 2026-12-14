#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-or-later
"""Write 16 fields of synthetic FM_S8 composite video to stdout."""

import argparse
import math
import struct
import sys

RATE = 15_360_000
FIELDS = 16


def bars(pal):
    # White, six colours at 75%, grey and black. Express Y, U and V in IRE.
    setup = 0 if pal else 7.5
    span = 100 - setup
    for r, g, b in ((1, 1, 1), (.75, .75, 0), (0, .75, .75), (0, .75, 0),
                    (.75, 0, .75), (.75, 0, 0), (0, 0, .75), (.4, .4, .4), (0, 0, 0)):
        y = .299 * r + .587 * g + .114 * b
        yield setup + span * y, span * (b - y) / 2.032, span * (r - y) / 1.140


def generate(pal):
    # Timing, burst and level convention from ../test/colour_test.c.
    fsc = 4_433_618.75 if pal else 315e6 / 88
    line = 64e-6 if pal else 227.5 / fsc
    field = (312.5 if pal else 262.5) * line
    colours = list(bars(pal))
    omega = math.tau * fsc / RATE
    samples = bytearray(round(FIELDS * field * RATE))
    for n in range(len(samples)):
        t = n / RATE
        tf = t % field
        us = (t % line) * 1e6
        sign = -1 if pal and int(t / line) % 2 else 1
        phase = omega * n  # continuous across lines and fields
        if tf < 3 * line:
            ire = -40 if tf % (line / 2) < 27.1e-6 else 0
        elif us < 4.7:
            ire = -40
        elif 5.6 < us < 7.8:
            ire = (-21.4 * (math.cos(phase) + sign * math.sin(phase)) / math.sqrt(2)
                   if pal else -20 * math.cos(phase))
        elif tf >= 20 * line and 10.5 <= us < 62:
            y, u, v = colours[int((us - 10.5) * len(colours) / 51.5)]
            ire = y + u * math.cos(phase) - sign * v * math.sin(phase)
        else:
            ire = 0
        samples[n] = round((-0.3 + 0.858 / 40 * ire) * 127 / math.pi) & 255
    return samples


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("standard", choices=("ntsc", "pal"))
    parser.add_argument("--fmrec", action="store_true", help="wrap samples in Raven recording headers")
    args = parser.parse_args()
    data = generate(args.standard == "pal")
    if args.fmrec:
        # Deliberately split across the decoder's 16-sample groups.
        block = 16381
        for at in range(0, len(data), block):
            part = data[at:at + block]
            sys.stdout.buffer.write(struct.pack("<QII", at, len(part), 0))
            sys.stdout.buffer.write(part)
    else:
        sys.stdout.buffer.write(data)
