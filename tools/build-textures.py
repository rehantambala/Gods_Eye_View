#!/usr/bin/env python3
"""Builds the 8192 x 4096 Earth textures in public/textures from NASA originals (public domain).
usage: build-textures.py world.topo.bathy.200407.3x21600x10800.jpg BlackMarble_2016_3km.jpg   (needs Pillow and numpy)"""
import sys
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
SIZE = (8192, 4096)
Image.open(sys.argv[1]).convert('RGB').resize(SIZE, Image.LANCZOS, reducing_gap=3).save('public/textures/earth-day-8k.jpg', quality=84, optimize=True, progressive=True)
# city lights are warm, moonlit ground is blue: what red has beyond the ground's share is light
a = np.asarray(Image.open(sys.argv[2]).convert('RGB').resize(SIZE, Image.LANCZOS, reducing_gap=3)).astype(np.float32)
light = np.clip((a[..., 0] - 0.42 * a[..., 2] - 14) * 1.35, 0, 255)
light[int(SIZE[1] * (150 / 180)):] = 0   # Antarctica: bright ice, no towns
Image.fromarray(light.astype(np.uint8)).save('public/textures/earth-lights-8k.jpg', quality=84, optimize=True)
