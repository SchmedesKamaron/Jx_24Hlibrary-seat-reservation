#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""复现 miniprogram/images/ 下的 8 个 tabBar 图标，纯标准库实现，无第三方依赖。

用法：python scripts/generate-tab-icons.py
输出：miniprogram/images/tab-{home,booking,orders,profile}[-active].png (81x81)
"""
import os
import struct
import zlib

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'miniprogram', 'images')
W = H = 81


def build_icon(kind):
    px = [[(0, 0, 0, 0) for _ in range(W)] for _ in range(H)]

    def put(x, y):
        if 0 <= x < W and 0 <= y < H:
            px[y][x] = (255, 255, 255, 255)

    def rect(x0, y0, x1, y1):
        for y in range(y0, y1 + 1):
            for x in range(x0, x1 + 1):
                put(x, y)

    def frame(x0, y0, x1, y1, t):
        rect(x0, y0, x1, y0 + t)
        rect(x0, y1 - t, x1, y1)
        rect(x0, y0, x0 + t, y1)
        rect(x1 - t, y0, x1, y1)

    def disc(cx, cy, r):
        for y in range(cy - r, cy + r + 1):
            for x in range(cx - r, cx + r + 1):
                if (x - cx) ** 2 + (y - cy) ** 2 <= r * r:
                    put(x, y)

    if kind == 'home':
        for y in range(12, 40):
            span = y - 12
            for x in range(40 - span, 41 + span):
                put(x, y)
        frame(20, 38, 60, 68, 5)
        rect(34, 52, 46, 68)
    elif kind == 'booking':
        frame(14, 17, 66, 68, 5)
        rect(14, 17, 66, 30)
        rect(24, 10, 30, 24)
        rect(51, 10, 57, 24)
        for cx in (27, 40, 53):
            for cy in (40, 53):
                disc(cx, cy, 4)
    elif kind == 'orders':
        for cy in (20, 38, 56):
            disc(19, cy, 5)
            rect(31, cy - 3, 66, cy + 3)
    else:
        disc(40, 25, 14)
        for y in range(44, 70):
            half = int(10 + 18 * ((y - 44) / 26.0))
            for x in range(40 - half, 41 + half):
                put(x, y)
    return px


def write_png(path, pixels, rgb):
    raw = bytearray()
    for row in pixels:
        raw.append(0)
        for p in row:
            raw.extend((rgb[0], rgb[1], rgb[2], p[3]))

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    blob = (b'\x89PNG\r\n\x1a\n'
            + chunk(b'IHDR', struct.pack('>IIBBBBB', W, H, 8, 6, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(bytes(raw), 9))
            + chunk(b'IEND', b''))
    with open(path, 'wb') as f:
        f.write(blob)


if __name__ == '__main__':
    os.makedirs(OUT, exist_ok=True)
    for name in ('home', 'booking', 'orders', 'profile'):
        shape = build_icon(name)
        write_png(os.path.join(OUT, 'tab-' + name + '.png'), shape, (138, 148, 166))
        write_png(os.path.join(OUT, 'tab-' + name + '-active.png'), shape, (27, 75, 115))
    print('generated 8 tab bar icons in', OUT)
