"""Preview only: renders each scene of the watch UI to a round-masked PNG.

    python render.py <out dir> [--probe] [scene ...]

Needs Pillow; `qrcode` for the sign-in scenes (a fixed pattern stands in
without it). QML is the stock Qt's qml tool (QML_EXE, default below).
"""
import os
import subprocess
import sys
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
QML = os.environ.get("QML_EXE", "F:/ct/qt/6.10.3/msvc2022_64/bin/qml.exe")
SCENES = ["home", "home-call", "home-scrolled", "home-end", "home-loading", "home-empty", "home-offline",
          "signin", "signin-waiting", "conversation", "conversation-top", "ambient-home", "ambient-signin"]


def qr_rows():
    try:
        import qrcode
    except ImportError:
        return "/".join("".join("1" if (r * c) % 3 == 0 else "0" for c in range(29)) for r in range(29))
    code = qrcode.QRCode(border=0, error_correction=qrcode.constants.ERROR_CORRECT_L)
    code.add_data("https://example.com/device?user_code=WDJB-MJHT")
    code.make()
    return "/".join("".join("1" if cell else "0" for cell in row) for row in code.get_matrix())


def main():
    probe = ["--probe"] if "--probe" in sys.argv else []
    sys.argv = [a for a in sys.argv if a != "--probe"]
    out = Path(sys.argv[1])
    out.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ, QT_SCALE_FACTOR="2", QT_FORCE_STDERR_LOGGING="1")
    for scene in sys.argv[2:] or SCENES:
        png = out / f"{scene}.png"
        raw = out / f"{scene}.raw.png"
        proc = subprocess.run([QML, "-I", str(HERE), str(HERE / "Preview.qml"), "--", scene, str(raw), qr_rows()] + probe,
                              env=env, capture_output=True, text=True, timeout=60)
        log = (proc.stdout + proc.stderr).strip()
        if log:
            print(f"[{scene}] {log}")
        if not raw.exists():
            print(f"[{scene}] no grab")
            continue
        shot = Image.open(raw).convert("RGBA")
        mask = Image.new("L", (shot.width * 4, shot.height * 4), 0)
        ImageDraw.Draw(mask).ellipse((0, 0, mask.width - 1, mask.height - 1), fill=255)
        shot.putalpha(mask.resize(shot.size, Image.LANCZOS))
        shot.save(png)
        raw.unlink()
        print(f"[{scene}] {png} {shot.size}")


if __name__ == "__main__":
    main()
