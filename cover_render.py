#!/usr/bin/env python3
"""Draws a reel cover / YouTube thumbnail from game frames. Called by cover.js with a JSON job on stdin.

Job: {out, orientation: portrait|landscape, layout: single|split, blurHud: bool,
      frames: [{path, cx}], headline, subline, badge, corner}
Prints {"out": path, "width": w, "height": h} on success.
"""
import json
import sys

from PIL import Image, ImageDraw, ImageEnhance, ImageFilter, ImageFont

FONT = "C:/Windows/Fonts/impact.ttf" if sys.platform == "win32" else "/System/Library/Fonts/Supplemental/Impact.ttf"
SIZES = {"portrait": (1080, 1920), "landscape": (1280, 720)}
YELLOW, WHITE, RED = (255, 214, 0), (255, 255, 255), (225, 30, 40)
PURPLE, PURPLE_LINE, BAND = (170, 60, 255), (200, 120, 255), (10, 8, 16)
# GTA HUD areas as fractions of the frame: minimap, health bar, compass, wanted stars / ammo.
HUD = [(0.0, 0.72, 0.21, 1.0), (0.0, 0.0, 0.15, 0.08), (0.3, 0.0, 0.7, 0.07), (0.78, 0.0, 1.0, 0.11)]


def font(size):
    return ImageFont.truetype(FONT, size)


def blur_hud(im):
    w, h = im.size
    mask = Image.new("L", im.size, 0)
    d = ImageDraw.Draw(mask)
    for x0, y0, x1, y1 in HUD:
        d.rectangle((x0 * w, y0 * h, x1 * w, y1 * h), fill=255)
    mask = mask.filter(ImageFilter.GaussianBlur(w / 80))  # feathered edge, no hard patch
    return Image.composite(im.filter(ImageFilter.GaussianBlur(w / 45)), im, mask)


def fill(im, w, h, cx):
    """Crop to w:h around horizontal focus cx (0..1), then resize."""
    iw, ih = im.size
    if iw / ih > w / h:
        cw = int(ih * w / h)
        x0 = max(0, min(iw - cw, int(cx * iw - cw / 2)))
        im = im.crop((x0, 0, x0 + cw, ih))
    else:
        ch = int(iw * h / w)
        y0 = (ih - ch) // 2
        im = im.crop((0, y0, iw, y0 + ch))
    im = im.resize((w, h), Image.LANCZOS)
    return ImageEnhance.Contrast(ImageEnhance.Color(im).enhance(1.25)).enhance(1.1)


def load(frame, blur):
    im = Image.open(frame["path"]).convert("RGB")
    return blur_hud(im) if blur else im


def fit_font(draw, text, max_w, start, min_size=40):
    size = start
    while size > min_size and draw.textlength(text, font=font(size)) > max_w:
        size -= 4
    return font(size)


def band(canvas, y0, y1):
    """Dark text band with purple glowing edges."""
    w, _ = canvas.size
    d = ImageDraw.Draw(canvas, "RGBA")
    for i in range(50):
        a = int(200 * (1 - i / 50))
        d.line((0, y0 - i, w, y0 - i), fill=BAND + (a,))
        d.line((0, y1 + i, w, y1 + i), fill=BAND + (a,))
    d.rectangle((0, y0, w, y1), fill=BAND + (235,))
    glow = Image.new("RGBA", canvas.size, (0, 0, 0, 0))
    g = ImageDraw.Draw(glow)
    for y in (y0, y1):
        g.rectangle((0, y - 5, w, y + 5), fill=PURPLE + (255,))
    glow = glow.filter(ImageFilter.GaussianBlur(10))
    canvas.paste(glow, (0, 0), glow)
    d = ImageDraw.Draw(canvas)
    for y in (y0, y1):
        d.rectangle((0, y - 2, w, y + 2), fill=PURPLE_LINE)


def text(d, xy, s, f, color, anchor="mm"):
    d.text(xy, s, font=f, fill=color, anchor=anchor, stroke_width=max(4, f.size // 16), stroke_fill="black")


def badge(canvas, label, x_right, y, size):
    f = font(size)
    tw = int(ImageDraw.Draw(canvas).textlength(label, font=f))
    b = Image.new("RGBA", (tw + size, int(size * 1.35)), (0, 0, 0, 0))
    bd = ImageDraw.Draw(b)
    bd.rounded_rectangle((0, 0, b.width - 1, b.height - 1), size // 5, fill=RED + (255,), outline=WHITE, width=max(4, size // 16))
    bd.text((b.width / 2, b.height / 2), label, font=f, fill=WHITE, anchor="mm", stroke_width=4, stroke_fill="black")
    b = b.rotate(-8, expand=True, resample=Image.BICUBIC)
    canvas.paste(b, (x_right - b.width, y), b)


def render(job):
    w, h = SIZES[job["orientation"]]
    frames = [load(f, job.get("blurHud", True)) for f in job["frames"]]
    canvas = Image.new("RGB", (w, h), BAND)
    portrait = job["orientation"] == "portrait"
    split = job["layout"] == "split" and len(frames) == 2

    if portrait:
        y0, y1 = int(h * 0.435), int(h * 0.545)  # inside Instagram's 3:4 grid crop
        if split:
            canvas.paste(fill(frames[0], w, y0 + 60, job["frames"][0]["cx"]), (0, 0))
            canvas.paste(fill(frames[1], w, h - y1 + 20, job["frames"][1]["cx"]), (0, y1 - 20))
        else:
            canvas.paste(fill(frames[0], w, h, job["frames"][0]["cx"]), (0, 0))
    else:
        y0, y1 = int(h * 0.70), int(h * 0.94)
        if split:
            canvas.paste(fill(frames[0], w // 2, h, job["frames"][0]["cx"]), (0, 0))
            canvas.paste(fill(frames[1], w - w // 2, h, job["frames"][1]["cx"]), (w // 2, 0))
            ImageDraw.Draw(canvas).rectangle((w // 2 - 3, 0, w // 2 + 3, y0), fill=PURPLE_LINE)
        else:
            canvas.paste(fill(frames[0], w, h, job["frames"][0]["cx"]), (0, 0))

    band(canvas, y0, y1)
    d = ImageDraw.Draw(canvas)
    head, sub = job.get("headline", "").strip(), job.get("subline", "").strip()
    bh = y1 - y0
    if head:
        hf = fit_font(d, head, w - 80, int(bh * (0.62 if sub else 0.8)))
        text(d, (w / 2, y0 + bh * (0.36 if sub else 0.5)), head, hf, YELLOW)
    if sub:
        sf = fit_font(d, sub, w - 120, int(bh * 0.36))
        text(d, (w / 2, y0 + bh * 0.78), sub, sf, WHITE)
    if job.get("corner"):
        cf = fit_font(d, job["corner"], w * 0.45, int(w * (0.1 if portrait else 0.08)))
        text(d, (int(w * 0.055), int(h * (0.16 if portrait else 0.12))), job["corner"], cf, WHITE, anchor="lm")
    if job.get("badge"):
        by = y1 + int(h * 0.03) if portrait else int(h * 0.06)  # landscape: top-right, the band fills the bottom
        badge(canvas, job["badge"], w - int(w * 0.04), by, int(w * (0.09 if portrait else 0.065)))

    canvas.save(job["out"], quality=93)
    return {"out": job["out"], "width": w, "height": h}


if __name__ == "__main__":
    print(json.dumps(render(json.load(sys.stdin))))
