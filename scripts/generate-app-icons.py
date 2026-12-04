#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["pillow==13.0.0", "resvg-py==0.5.0"]
# ///
"""Regenerate launcher icons: uv run scripts/generate-app-icons.py."""

from io import BytesIO
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps
import resvg_py

ROOT = Path(__file__).resolve().parent.parent
ICONS = ROOT / "assets/icons"
BACKGROUND = "#101010"


def render(svg, size, background=None):
    return Image.open(BytesIO(resvg_py.svg_to_bytes(
        svg_string=svg, width=size, height=size, background=background,
    ))).convert("RGBA")


def save(image, relative):
    image.save(ROOT / relative, optimize=True)


def main():
    svg = (ICONS / "moonfin_logo.svg").read_text()
    # Wrap the source geometry, preserving its gradients. Keep every corner
    # inside the central 80%-diameter safe circle for maskable icons.
    content = svg[svg.index(">") + 1:svg.rindex("</svg>")]
    inset_svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">\n'
        f'<g transform="translate(102.4 102.4) scale(0.8)">{content}</g>\n</svg>\n'
    )
    maskable = inset_svg.replace(
        '<g transform=', f'<rect width="1024" height="1024" fill="{BACKGROUND}"/>\n<g transform=',
    )
    (ICONS / "moonfin_maskable.svg").write_text(maskable)
    mac_svg = inset_svg.replace(
        '<g transform=', f'<rect x="80" y="80" width="864" height="864" rx="190" fill="{BACKGROUND}"/>\n<g transform=',
    )

    save(render(svg, 512), "assets/icons/moonfin.png")
    save(render(svg, 512), "fdroid/metadata/org.moonfin.androidtv/en-US/icon.png")
    save(render(svg, 1024), "assets/icons/app_icon.png")
    save(render(svg, 64), "web/favicon.png")
    (ROOT / "web/favicon.svg").write_text(svg)
    render(svg, 64).save(ROOT / "web/favicon.ico", sizes=[(size, size) for size in (16, 32, 48, 64)])
    # iOS home-screen icons must carry their own opaque background.
    save(render(svg, 180, BACKGROUND).convert("RGB"), "web/apple-touch-icon.png")
    save(render(svg, 117, BACKGROUND).convert("RGB"), "tizen/tv/icon.png")
    for size in (192, 512):
        save(render(svg, size, BACKGROUND).convert("RGB"), f"web/icons/Icon-{size}.png")
        save(render(maskable, size).convert("RGB"), f"web/icons/Icon-maskable-{size}.png")

    for density, size in {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}.items():
        directory = f"android/app/src/main/res/mipmap-{density}"
        save(render(svg, size, BACKGROUND).convert("RGB"), f"{directory}/ic_launcher.png")
        save(render(inset_svg, round(size * 2.25)), f"{directory}/ic_launcher_foreground.png")

    for platform in ("ios", "macos"):
        directory = Path(platform) / "Runner/Assets.xcassets/AppIcon.appiconset"
        catalog = json.loads((ROOT / directory / "Contents.json").read_text())
        for entry in {item["filename"]: item for item in catalog["images"] if "filename" in item}.values():
            size = round(float(entry["size"].split("x")[0]) * float(entry["scale"].rstrip("x")))
            image = render(mac_svg, size) if platform == "macos" else render(svg, size, BACKGROUND).convert("RGB")
            save(image, directory / entry["filename"])

    image = render(svg, 256, BACKGROUND)
    image.save(ROOT / "windows/runner/resources/app_icon.ico", sizes=[(size, size) for size in (16, 24, 32, 48, 64, 128, 256)])
    # Preserve the TV banner's existing wordmark; replace only its icon area.
    banner_path = "android/app/src/main/res/drawable-nodpi/moonfin_tv_banner.png"
    with Image.open(ROOT / banner_path) as source:
        banner = source.convert("RGBA")
    ImageDraw.Draw(banner).rectangle((0, 0, 85, 179), fill=banner.getpixel((0, 0)))
    banner.alpha_composite(render(svg, 128), (-14, 26))
    save(banner, banner_path)

    # Retain the original lettering, replacing the mark in the shared wordmark.
    wordmark_path = "assets/images/logo_and_text.png"
    with Image.open(ROOT / wordmark_path) as source:
        wordmark = source.convert("RGBA")
    ImageDraw.Draw(wordmark).rectangle((0, 0, 270, 265), fill=(0, 0, 0, 0))
    mark = render(svg, 1024)
    mark = mark.crop(mark.getbbox())
    wordmark_icon = ImageOps.contain(mark, (210, 250), Image.Resampling.LANCZOS)
    wordmark.alpha_composite(wordmark_icon, ((270 - wordmark_icon.width) // 2, (266 - wordmark_icon.height) // 2))
    save(wordmark, wordmark_path)

    splash = Image.new("RGBA", (1920, 1080), BACKGROUND)
    splash.alpha_composite(wordmark, ((1920 - wordmark.width) // 2, (1080 - wordmark.height) // 2))
    save(splash.convert("RGB"), "assets/images/splash.png")

    # Apple TV uses rectangular, layered icons plus two top-shelf formats.
    tv_assets = ROOT / "tvos/Runner/Assets.xcassets/AppIcon.brandassets"
    for path in tv_assets.rglob("*.png"):
        with Image.open(path) as source:
            size = source.size
        front = "Front.imagestacklayer" in path.parts
        canvas = Image.new("RGBA", size, (0, 0, 0, 0) if front else BACKGROUND)
        if "Top Shelf" in str(path):
            lettering = ImageOps.contain(wordmark, (round(size[0] * .7), round(size[1] * .37)), Image.Resampling.LANCZOS)
            canvas.alpha_composite(lettering, ((size[0] - lettering.width) // 2, (size[1] - lettering.height) // 2))
        elif front:
            icon = render(svg, round(size[1] * .95))
            canvas.alpha_composite(icon, ((size[0] - icon.width) // 2, (size[1] - icon.height) // 2))
        save(canvas if front else canvas.convert("RGB"), path.relative_to(ROOT))
    print("Regenerated all logos, wordmarks, splash art and platform launcher icons.")


if __name__ == "__main__":
    main()
