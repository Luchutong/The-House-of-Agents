#!/usr/bin/env python3
"""Generate crisp, reproducible brand icons for The House of Agents.

Renders the geometric "House of Agents" sanctuary + multi-agent triad mark at
4x supersampled resolution (2048x2048) using Pillow and exports all PNG/ICO
brand variants plus the matching vector SVG logo.
"""

from __future__ import annotations

import io
import math
import struct
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

REPO_ROOT = Path(__file__).resolve().parent.parent
WINDOWS_ICON_SIZES = (16, 24, 32, 48, 64, 128, 256)


def encode_png_ico(images: list[tuple[int, bytes]]) -> bytes:
    header_size = 6
    entry_size = 16
    offset = header_size + entry_size * len(images)
    header = bytearray(struct.pack("<HHH", 0, 1, len(images)))
    for size, data in images:
        encoded = 0 if size == 256 else size
        header += struct.pack("<BBBBHHII", encoded, encoded, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
    return bytes(header) + b"".join(data for _, data in images)


def png_bytes(img: Image.Image) -> bytes:
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def lerp(a: float, b: float, t: float) -> float:
    return a + (b - a) * t


def lerp_rgb(c1: tuple[int, int, int], c2: tuple[int, int, int], t: float) -> tuple[int, int, int]:
    return (
        int(round(lerp(c1[0], c2[0], t))),
        int(round(lerp(c1[1], c2[1], t))),
        int(round(lerp(c1[2], c2[2], t))),
    )


def make_squircle_mask(size: int, inset: int, radius: int) -> Image.Image:
    mask = Image.new("L", (size, size), 0)
    draw = ImageDraw.Draw(mask)
    draw.rounded_rectangle(
        [inset, inset, size - inset - 1, size - inset - 1],
        radius=radius,
        fill=255,
    )
    return mask


def render_icon(variant: str = "prod", canvas_size: int = 2048) -> Image.Image:
    palettes = {
        "prod": {
            "bg_top": (15, 19, 28),
            "bg_bottom": (26, 33, 48),
            "glow_primary": (56, 189, 248),
            "glow_warm": (245, 158, 11),
            "rim": (255, 255, 255, 42),
            "house": (248, 250, 252, 255),
            "link": (148, 163, 184, 190),
            "node_top": (245, 158, 11, 255),
            "node_top_core": (254, 243, 199, 255),
            "node_left": (56, 189, 248, 255),
            "node_left_core": (224, 242, 254, 255),
            "node_right": (129, 140, 248, 255),
            "node_right_core": (224, 231, 255, 255),
            "grid": None,
        },
        "dev": {
            "bg_top": (17, 37, 74),
            "bg_bottom": (28, 60, 112),
            "glow_primary": (96, 165, 250),
            "glow_warm": (56, 189, 248),
            "rim": (191, 219, 254, 70),
            "house": (248, 250, 252, 255),
            "link": (147, 197, 253, 210),
            "node_top": (250, 204, 21, 255),
            "node_top_core": (254, 249, 195, 255),
            "node_left": (56, 189, 248, 255),
            "node_left_core": (224, 242, 254, 255),
            "node_right": (165, 180, 252, 255),
            "node_right_core": (238, 242, 255, 255),
            "grid": (147, 197, 253, 26),
        },
        "nightly": {
            "bg_top": (26, 17, 48),
            "bg_bottom": (46, 26, 78),
            "glow_primary": (167, 139, 250),
            "glow_warm": (251, 191, 36),
            "rim": (221, 214, 254, 58),
            "house": (248, 250, 252, 255),
            "link": (196, 181, 253, 200),
            "node_top": (251, 191, 36, 255),
            "node_top_core": (254, 243, 199, 255),
            "node_left": (56, 189, 248, 255),
            "node_left_core": (224, 242, 254, 255),
            "node_right": (192, 132, 252, 255),
            "node_right_core": (243, 232, 255, 255),
            "grid": None,
        },
    }
    p = palettes[variant]
    s = canvas_size
    inset = int(s * 0.055)
    radius = int(s * 0.225)

    # Vertical gradient background
    bg = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    grad_col = Image.new("RGB", (1, s))
    for y in range(s):
        t = y / max(s - 1, 1)
        grad_col.putpixel((0, y), lerp_rgb(p["bg_top"], p["bg_bottom"], t))
    grad = grad_col.resize((s, s), Image.Resampling.BILINEAR).convert("RGBA")

    # Soft ambient aura behind the house/triad
    aura = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    ad = ImageDraw.Draw(aura)
    ad.ellipse(
        [int(s * 0.22), int(s * 0.16), int(s * 0.78), int(s * 0.72)],
        fill=(*p["glow_warm"], 46),
    )
    ad.ellipse(
        [int(s * 0.14), int(s * 0.42), int(s * 0.64), int(s * 0.90)],
        fill=(*p["glow_primary"], 42),
    )
    aura = aura.filter(ImageFilter.GaussianBlur(radius=int(s * 0.12)))
    grad = Image.alpha_composite(grad, aura)

    # Optional blueprint grid for dev variant
    if p["grid"] is not None:
        grid_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
        gd = ImageDraw.Draw(grid_layer)
        step = s // 12
        for pos in range(step, s, step):
            gd.line([(pos, 0), (pos, s)], fill=p["grid"], width=max(2, s // 512))
            gd.line([(0, pos), (s, pos)], fill=p["grid"], width=max(2, s // 512))
        grad = Image.alpha_composite(grad, grid_layer)

    # Mask into rounded squircle
    mask = make_squircle_mask(s, inset, radius)
    bg.paste(grad, (0, 0), mask)

    # Crisp subtle inner rim
    rim_layer = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    rd = ImageDraw.Draw(rim_layer)
    rim_w = max(6, int(s * 0.008))
    rd.rounded_rectangle(
        [inset + rim_w // 2, inset + rim_w // 2, s - inset - rim_w // 2 - 1, s - inset - rim_w // 2 - 1],
        radius=max(1, radius - rim_w // 2),
        outline=p["rim"],
        width=rim_w,
    )
    bg = Image.alpha_composite(bg, rim_layer)

    # Geometry of the architectural "House of Agents" mark
    # Balanced roof chevron + twin vertical sanctuary pillars + bottom threshold wings
    cx = s * 0.50
    roof_apex = (cx, s * 0.215)
    roof_left = (s * 0.205, s * 0.475)
    roof_right = (s * 0.795, s * 0.475)
    wall_left_x = s * 0.285
    wall_right_x = s * 0.715
    wall_top_y = s * 0.435
    wall_bottom_y = s * 0.765
    stroke_w = int(s * 0.068)

    # Agent triad coordinates inside the sanctuary
    node_top = (cx, s * 0.455)
    node_left = (s * 0.395, s * 0.655)
    node_right = (s * 0.605, s * 0.655)

    # Soft glow under the agent nodes
    node_glow = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    ngd = ImageDraw.Draw(node_glow)
    for (nx, ny), col in [
        (node_top, p["node_top"][:3]),
        (node_left, p["node_left"][:3]),
        (node_right, p["node_right"][:3]),
    ]:
        gr = s * 0.088
        ngd.ellipse([nx - gr, ny - gr, nx + gr, ny + gr], fill=(*col, 95))
    node_glow = node_glow.filter(ImageFilter.GaussianBlur(radius=int(s * 0.035)))
    bg = Image.alpha_composite(bg, node_glow)

    mark = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    md = ImageDraw.Draw(mark)

    def draw_capsule(p0: tuple[float, float], p1: tuple[float, float], width: int, fill: tuple[int, int, int, int]) -> None:
        md.line([p0, p1], fill=fill, width=width)
        r = width / 2.0
        for px, py in (p0, p1):
            md.ellipse([px - r, py - r, px + r, py + r], fill=fill)

    # Draw network links connecting the 3 agent nodes
    link_w = int(s * 0.026)
    draw_capsule(node_top, node_left, link_w, p["link"])
    draw_capsule(node_top, node_right, link_w, p["link"])
    draw_capsule(node_left, node_right, link_w, p["link"])

    # Draw architectural house frame (roof chevron + pillars + short base feet)
    draw_capsule(roof_left, roof_apex, stroke_w, p["house"])
    draw_capsule(roof_apex, roof_right, stroke_w, p["house"])
    draw_capsule((wall_left_x, wall_top_y), (wall_left_x, wall_bottom_y), stroke_w, p["house"])
    draw_capsule((wall_right_x, wall_top_y), (wall_right_x, wall_bottom_y), stroke_w, p["house"])
    # Subtle inward base foundation segments framing an open portal
    draw_capsule((wall_left_x, wall_bottom_y), (s * 0.355, wall_bottom_y), stroke_w, p["house"])
    draw_capsule((s * 0.645, wall_bottom_y), (wall_right_x, wall_bottom_y), stroke_w, p["house"])

    # Draw the three glowing agent nodes
    for (nx, ny), outer_col, core_col, nr_ratio in [
        (node_top, p["node_top"], p["node_top_core"], 0.068),
        (node_left, p["node_left"], p["node_left_core"], 0.056),
        (node_right, p["node_right"], p["node_right_core"], 0.056),
    ]:
        nr = s * nr_ratio
        cr = nr * 0.44
        md.ellipse([nx - nr, ny - nr, nx + nr, ny + nr], fill=outer_col)
        md.ellipse([nx - cr, ny - cr, nx + cr, ny + cr], fill=core_col)

    bg = Image.alpha_composite(bg, mark)
    return bg


def write_svg_logo(path: Path) -> None:
    svg = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" fill="none">
  <defs>
    <linearGradient id="hoa-bg" x1="512" y1="56" x2="512" y2="968" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#0F131C"/>
      <stop offset="100%" stop-color="#1A2130"/>
    </linearGradient>
    <radialGradient id="hoa-aura-warm" cx="50%" cy="44%" r="36%">
      <stop offset="0%" stop-color="#F59E0B" stop-opacity="0.22"/>
      <stop offset="100%" stop-color="#F59E0B" stop-opacity="0"/>
    </radialGradient>
    <radialGradient id="hoa-aura-cool" cx="40%" cy="66%" r="34%">
      <stop offset="0%" stop-color="#38BDF8" stop-opacity="0.18"/>
      <stop offset="100%" stop-color="#38BDF8" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect x="56" y="56" width="912" height="912" rx="230" fill="url(#hoa-bg)"/>
  <rect x="56" y="56" width="912" height="912" rx="230" fill="url(#hoa-aura-warm)"/>
  <rect x="56" y="56" width="912" height="912" rx="230" fill="url(#hoa-aura-cool)"/>
  <rect x="60" y="60" width="904" height="904" rx="226" stroke="#FFFFFF" stroke-opacity="0.16" stroke-width="8"/>
  <g stroke="#94A3B8" stroke-opacity="0.75" stroke-width="26" stroke-linecap="round">
    <line x1="512" y1="466" x2="404" y2="671"/>
    <line x1="512" y1="466" x2="620" y2="671"/>
    <line x1="404" y1="671" x2="620" y2="671"/>
  </g>
  <g stroke="#F8FAFC" stroke-width="70" stroke-linecap="round" stroke-linejoin="round">
    <path d="M210 486 L512 220 L814 486"/>
    <path d="M292 445 V783 H364"/>
    <path d="M732 445 V783 H660"/>
  </g>
  <circle cx="512" cy="466" r="70" fill="#F59E0B"/>
  <circle cx="512" cy="466" r="30" fill="#FEF3C7"/>
  <circle cx="404" cy="671" r="57" fill="#38BDF8"/>
  <circle cx="404" cy="671" r="25" fill="#E0F2FE"/>
  <circle cx="620" cy="671" r="57" fill="#818CF8"/>
  <circle cx="620" cy="671" r="25" fill="#E0E7FF"/>
</svg>
"""
    path.write_text(svg, encoding="utf-8")


def export_variant(variant: str, targets: dict[str, Path]) -> Image.Image:
    master = render_icon(variant=variant, canvas_size=2048)

    def resized(sz: int) -> Image.Image:
        return master.resize((sz, sz), Image.Resampling.LANCZOS)

    png1024 = png_bytes(resized(1024))
    for key in ("ios", "macos", "universal"):
        targets[key].parent.mkdir(parents=True, exist_ok=True)
        targets[key].write_bytes(png1024)

    size_map = {
        "apple_touch": 180,
        "web_192": 192,
        "web_512": 512,
        "fav_16": 16,
        "fav_32": 32,
    }
    for key, sz in size_map.items():
        targets[key].parent.mkdir(parents=True, exist_ok=True)
        targets[key].write_bytes(png_bytes(resized(sz)))

    ico_frames = [(sz, png_bytes(resized(sz))) for sz in WINDOWS_ICON_SIZES]
    ico_data = encode_png_ico(ico_frames)
    for key in ("fav_ico", "win_ico"):
        targets[key].parent.mkdir(parents=True, exist_ok=True)
        targets[key].write_bytes(ico_data)

    return resized(1024)


def main() -> None:
    variant_targets = {
        "prod": {
            "ios": REPO_ROOT / "assets/prod/black-ios-1024.png",
            "macos": REPO_ROOT / "assets/prod/black-macos-1024.png",
            "universal": REPO_ROOT / "assets/prod/black-universal-1024.png",
            "apple_touch": REPO_ROOT / "assets/prod/t3-black-web-apple-touch-180.png",
            "web_192": REPO_ROOT / "assets/prod/t3-black-web-icon-192x192.png",
            "web_512": REPO_ROOT / "assets/prod/t3-black-web-icon-512x512.png",
            "fav_16": REPO_ROOT / "assets/prod/t3-black-web-favicon-16x16.png",
            "fav_32": REPO_ROOT / "assets/prod/t3-black-web-favicon-32x32.png",
            "fav_ico": REPO_ROOT / "assets/prod/t3-black-web-favicon.ico",
            "win_ico": REPO_ROOT / "assets/prod/t3-black-windows.ico",
        },
        "dev": {
            "ios": REPO_ROOT / "assets/dev/blueprint-ios-1024.png",
            "macos": REPO_ROOT / "assets/dev/blueprint-macos-1024.png",
            "universal": REPO_ROOT / "assets/dev/blueprint-universal-1024.png",
            "apple_touch": REPO_ROOT / "assets/dev/blueprint-web-apple-touch-180.png",
            "web_192": REPO_ROOT / "assets/dev/blueprint-web-icon-192x192.png",
            "web_512": REPO_ROOT / "assets/dev/blueprint-web-icon-512x512.png",
            "fav_16": REPO_ROOT / "assets/dev/blueprint-web-favicon-16x16.png",
            "fav_32": REPO_ROOT / "assets/dev/blueprint-web-favicon-32x32.png",
            "fav_ico": REPO_ROOT / "assets/dev/blueprint-web-favicon.ico",
            "win_ico": REPO_ROOT / "assets/dev/blueprint-windows.ico",
        },
        "nightly": {
            "ios": REPO_ROOT / "assets/nightly/nightly-ios-1024.png",
            "macos": REPO_ROOT / "assets/nightly/nightly-macos-1024.png",
            "universal": REPO_ROOT / "assets/nightly/nightly-universal-1024.png",
            "apple_touch": REPO_ROOT / "assets/nightly/nightly-web-apple-touch-180.png",
            "web_192": REPO_ROOT / "assets/nightly/nightly-web-icon-192x192.png",
            "web_512": REPO_ROOT / "assets/nightly/nightly-web-icon-512x512.png",
            "fav_16": REPO_ROOT / "assets/nightly/nightly-web-favicon-16x16.png",
            "fav_32": REPO_ROOT / "assets/nightly/nightly-web-favicon-32x32.png",
            "fav_ico": REPO_ROOT / "assets/nightly/nightly-web-favicon.ico",
            "win_ico": REPO_ROOT / "assets/nightly/nightly-windows.ico",
        },
    }

    for variant, targets in variant_targets.items():
        export_variant(variant, targets)

    write_svg_logo(REPO_ROOT / "assets/prod/logo.svg")

    # Keep apps/web/public synced with the production House of Agents icons.
    web_public_map = {
        REPO_ROOT / "assets/prod/t3-black-web-favicon.ico": REPO_ROOT / "apps/web/public/favicon.ico",
        REPO_ROOT / "assets/prod/t3-black-web-favicon-16x16.png": REPO_ROOT / "apps/web/public/favicon-16x16.png",
        REPO_ROOT / "assets/prod/t3-black-web-favicon-32x32.png": REPO_ROOT / "apps/web/public/favicon-32x32.png",
        REPO_ROOT / "assets/prod/t3-black-web-apple-touch-180.png": REPO_ROOT / "apps/web/public/apple-touch-icon.png",
        REPO_ROOT / "assets/prod/t3-black-web-icon-192x192.png": REPO_ROOT / "apps/web/public/icon-192x192.png",
        REPO_ROOT / "assets/prod/t3-black-web-icon-512x512.png": REPO_ROOT / "apps/web/public/icon-512x512.png",
    }
    for src, dst in web_public_map.items():
        dst.write_bytes(src.read_bytes())

    print("Generated all House of Agents icon variants (prod, dev, nightly, web/public, logo.svg).")


if __name__ == "__main__":
    main()
