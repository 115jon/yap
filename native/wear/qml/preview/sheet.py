"""Preview only: tiles rendered scenes onto one grey sheet for review.

    python sheet.py <dir> <out.png> scene [scene ...]
"""
import sys
from pathlib import Path

from PIL import Image

src, out, names = Path(sys.argv[1]), sys.argv[2], sys.argv[3:]
cols = min(3, len(names))
rows = -(-len(names) // cols)
sheet = Image.new("RGB", (cols * 486 + 20, rows * 486 + 20), "#3a3a3e")
for i, name in enumerate(names):
    shot = Image.open(src / f"{name}.png")
    sheet.paste(shot, (20 + (i % cols) * 486, 20 + (i // cols) * 486), shot)
sheet.save(out)
