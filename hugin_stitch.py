"""
Minimal Hugin 360 stitching pipeline.

Sequence:
  pto_gen -> pto_var (priors) -> cpfind --multirow -> cpclean
  -> linefind -> geocpset -e -> autooptimiser -a -m -l
  -> pano_modify --projection=2 --fov=360x180 --canvas=AUTO
  -> nadir exclude mask (bottom-centre of image 21)
  -> nona -m TIFF_m -> enblend -w --fine-mask
  -> flatten alpha to black, enforce 2:1

Pipeline tuning notes:
  - autooptimiser: -s is intentionally omitted. Priors force roll=0 but
    capture gate only enforces |roll| < 1.5°, so actual roll is never
    exactly 0. With -s, autooptimiser can't correct that ~1° error and
    instead moves cameras to wrong positions - causing doubled/warped
    objects. Without -s, mean CP error drops from ~14px to ~5px.
  - geocpset -e is inserted between linefind and autooptimiser to bridge
    featureless gaps (blank walls, plain ceilings/floors) with synthetic
    control points, using yaw/pitch priors to infer overlap regions.

Mask fix (v3): the .pto 'i' lines describe images in declaration order;
image N is the Nth i-line. Counts i-lines and inserts the k-line after
the matching one.
"""

from __future__ import annotations

import logging
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

from PIL import Image

Image.MAX_IMAGE_PIXELS = None
logger = logging.getLogger(__name__)

JPEG_QUALITY = 95  # 100 file size ~20-25MB, 95 size ~7.5MB
NADIR_IDX = 21

TOOLS = ["pto_gen", "pto_var", "cpfind", "cpclean", "linefind",
         "geocpset", "autooptimiser", "pano_modify", "nona", "enblend"]

current_step = None  # which tool is running right now, jobs.py reads this


# output: names of the tools that are not installed, e.g. ["nona", "enblend"], [] if all are there
def find_missing_tools():
    missing = []
    for t in TOOLS:
        if shutil.which(t) is None:  # which = where the program is, None if it is not installed
            missing.append(t)
    return missing


def check_tools():
    missing = find_missing_tools()
    if missing:
        raise RuntimeError("Missing: " + ", ".join(missing))


# input:  args     = list of str/Path (first is program, rest are args)
#         cwd      = folder to run command in
#         step     = label for logging, e.g. "3/9 cpfind"
#         timeout  = seconds before kill
# output: subprocess.CompletedProcess
#         or raises RuntimeError if exit code != 0
def run(args, cwd, step, timeout=3600):
    global current_step  # change the variable at the top of the file, not a new one inside run()
    current_step = step
    new_args = []
    for a in args:
        new_args.append(str(a))
    args = new_args
    logger.info("[%s] %s", step, " ".join(args))
    t0 = time.time()
    p = subprocess.run(args, cwd=str(cwd), timeout=timeout,
                       text=True, capture_output=True)
    logger.info("[%s] done in %.1fs", step, time.time() - t0)
    if p.returncode != 0:
        raise RuntimeError(
            "Command failed (%d): %s\n--- stdout ---\n%s\n--- stderr ---\n%s"
            % (p.returncode, " ".join(args), p.stdout, p.stderr))
    return p


# input:  list of dicts (one per image), each entry is either:
#           {"yaw": 0.0, "pitch": 0.0}
#           None                                          # no gyro data for this image
#         or None / [] entirely (meaning "no orientations at all")
# output: list of (yaw, pitch, roll=0.0) tuples, same length as input,
#         with None at positions that had no data. Or None if no input.
def orientations_to_priors(orientations):
    """Return [(yaw, pitch, roll=0), ...] or None. Roll forced to 0."""
    if not orientations:
        return None
    out = []
    for o in orientations:
        if o is None:
            out.append(None)
            continue
        yaw = float(o["yaw"])
        pitch = float(o["pitch"])
        out.append((yaw % 360.0, pitch, 0.0))
    return out


# writes priors into the .pto via pto_var
# input:  pto_in  = path to .pto (from pto_gen)
#         pto_out = path where updated .pto should go
#         priors  = output of orientations_to_priors() (list of tuples/None, or None)
# output: writes pto_out file.
#         If priors is None / empty / all-None, just copies pto_in to pto_out.
def apply_priors(pto_in, pto_out, priors):
    if not priors:
        logger.info("[priors] none - skipping pto_var")
        shutil.copyfile(pto_in, pto_out)
        return
    a = []
    n = 0
    for i, o in enumerate(priors):
        if o is None:
            continue
        yaw, pitch, roll = o
        #: .4f = write the number with exactly 4 decimals, "y3=60.0000"
        a.append(f"y{i}={yaw:.4f}")
        a.append(f"p{i}={pitch:.4f}")
        a.append(f"r{i}={roll:.4f}")
        n += 1
    if not a:
        shutil.copyfile(pto_in, pto_out)
        return
    logger.info("[priors] applying %d sets (roll forced to 0)", n)
    joined = ",".join(a)
    run(["pto_var", f"--set={joined}", "-o", pto_out, pto_in],
        pto_in.parent, "2/9 pto_var")


# input:  path to .pto
# output: int, number of lines starting with "c " (control points)
def count_cps(path):
    n = 0
    with open(path, "r", encoding="utf-8", errors="ignore") as f:
        for line in f:
            if line.startswith("c "):
                n += 1
    return n


# injects an exclude mask for one image so its content is hidden from the pano
# input:  pto_path  = path to .pto file (modified in place)
#         img_idx   = which image (0-based) to mask
#         polygon   = list of (x, y) pixel coords in that image
# output: .pto file updated with a "k" line after the img_idx-th "i" line
def add_exclude_mask(pto_path, img_idx, polygon):
    # Inject a Hugin exclude mask ('k' line) for one image
    parts = []
    for x, y in polygon:
        parts.append(f"{int(x)} {int(y)}")
    pts = " ".join(parts)
    mask_line = f'k i{img_idx} t0 p"{pts}"\n'

    lines = pto_path.read_text().splitlines(keepends=True)
    out = []
    inserted = False
    i_line_count = 0
    for line in lines:
        out.append(line)
        if line.startswith("i "):
            if i_line_count == img_idx:
                out.append(mask_line)
                inserted = True
            i_line_count += 1
    if inserted:
        pto_path.write_text("".join(out))
        logger.info("[mask] hiding feet region on image %d (%d-point polygon)",
            img_idx, len(polygon))
    else:
        logger.warning("[mask] image %d not found (only %d i-lines) - mask NOT applied",
                       img_idx, i_line_count)


# input:  w, h = image dimensions in pixels
# output: list of (x, y) points, rectangle covering bottom-centre
def nadir_mask_polygon(w, h):
    # Rectangle covering bottom-centre of nadir frame (legs/feet)
    return [
        (int(w * 0.20), int(h * 0.62)),  # top left
        (int(w * 0.80), int(h * 0.62)),  # top right
        (int(w * 0.80), int(h * 0.99)),  # bottom right
        (int(w * 0.20), int(h * 0.99)),  # bottom left
    ]


# final step: TIFF -> JPEG
# input:  source_tif_path = path to blended TIFF (from enblend)
#         dest_jpg_path   = output path for JPEG
#         quality         = JPEG quality (0-100)
#         max_width       = if set, downscale so width <= this
# output: writes JPEG with 2:1 aspect ratio, transparency flattened to black
def flatten(source_tif_path, dest_jpg_path, quality, max_width):
    # nona -m TIFF_m always writes RGBA (alpha for unmapped regions).
    # enblend preserves that alpha through the blend.
    # Flatten onto black: transparent regions (masked feet) become black.
    rgba = Image.open(source_tif_path)  # has alpha channel
    canvas = Image.new("RGB", rgba.size, (0, 0, 0))  # create new black image
    # [-1] = alpha channel. Paste opaque pixels, skip transparent ones.
    # Transparent spots stay black - but after enblend, most are already
    # filled by neighbors, so black only appears where NO image covered.
    # [-1] is alpha channel, we paste everything except that feet region, which remains black
    canvas.paste(rgba, mask=rgba.split()[-1])
    pano = canvas

    w, h = pano.size  # pano is the pano_modify size, max_width is 8192
    if w > max_width:
        new_w = max_width
        new_h = int(h * max_width / w)
        # Image.LANCZOS - resampling filter or high quality downscaling
        pano = pano.resize((new_w, new_h), Image.LANCZOS)
        w, h = pano.size

    # enforce 2:1 aspect (equirectangular standard); handles ±1px rounding
    target_height = w // 2          # for 2:1 aspect ratio (equirectangular standard)
    if h != target_height:
        if h > target_height:
            # too tall → crop excess from top and bottom evenly (keeps horizon centered)
            excess = h - target_height
            trim_top = excess // 2
            trim_bottom = excess - trim_top

            # the two corners of the rectangle we keep:
            top_left_x = 0
            top_left_y = trim_top
            bottom_right_x = w
            bottom_right_y = h - trim_bottom

            pano = pano.crop((top_left_x, top_left_y,
                              bottom_right_x, bottom_right_y))
        else:
            # too short → pad top and bottom with black, evenly (keeps horizon centered)
            missing = target_height - h
            pad_top = missing // 2

            padded = Image.new("RGB", (w, target_height), (0, 0, 0))
            padded.paste(pano, (0, pad_top))
            pano = padded

    pano.save(dest_jpg_path, "JPEG", quality=quality)
    logger.info("[out] %s (%.1f MB)",
                dest_jpg_path.name, dest_jpg_path.stat().st_size / 1e6)


# main entry point: runs the whole pipeline, returns output JPEG path
def stitch_hugin(image_paths, output_jpeg, orientations=None,
                 canvas_width=None, input_fov=None):
    check_tools()

    paths = []
    for p in image_paths:
        paths.append(Path(p).resolve())
    n = len(paths)
    logger.info("[input] %d images, fov=%s, canvas=%s", n, input_fov, canvas_width)

    priors = orientations_to_priors(orientations)

    out = Path(output_jpeg).resolve()
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix="hugin_min_"))
    try:
        # --- step 1/9: build initial .pto from images ---
        p0 = tmp / "project_0.pto"  # path of the project file pto_gen will create
        cmd = ["pto_gen", "-o", p0]  # -o = output, write the result to p0
        if input_fov is not None:
            cmd.append("--fov")
            cmd.append(str(input_fov))
        cmd.extend(paths)  # adds the 22 photo paths one by one to the end of cmd
        run(cmd, tmp, "1/9 pto_gen")

        # --- step 2/9: inject orientation priors ---
        p1 = tmp / "project_1_priors.pto"
        apply_priors(p0, p1, priors)

        # --- step 3/9: find control points (feature matches) ---
        p2 = tmp / "project_2_cp.pto"
        cp_ok = True
        try:
            # --multirow = first match photos taken one after another, which ideally gives one group per row,
            # then join the groups by matching the first and last photo of each group
            run(["cpfind", "--multirow", "-o", p2, p1],
                tmp, "3/9 cpfind", timeout=1800)
        except RuntimeError as e:
            logger.warning("[cpfind] failed: %s", e)
            cp_ok = False
            p2 = p1
        if cp_ok:
            nc = count_cps(p2)
        else:
            nc = 0
        logger.info("[cpfind] %d control points", nc)
        if cp_ok and nc == 0:
            raise RuntimeError("cpfind found 0 control points")

        # --- step 4/9: drop bad control points ---
        p3 = tmp / "project_3_clean.pto"
        run(["cpclean", "-o", p3, p2], tmp, "4/9 cpclean")
        logger.info("[cpclean] %d -> %d", nc, count_cps(p3))

        # --- step 5/9: find straight lines (helps alignment) ---
        p4 = tmp / "project_4_lines.pto"
        run(["linefind", "-o", p4, p3], tmp, "5/9 linefind")

        # --- step 5.5: bridge featureless gaps with synthetic CPs ---
        p4b = tmp / "project_4b_geocps.pto"
        # -e = add points to every overlapping pair that has none (e.g. plain ceiling + each upper photo),
        # without -e it would only add points to a specific photo that has zero points with all its neighbours
        run(["geocpset", "-e", "-o", p4b, p4], tmp, "5.5/9 geocpset")
        logger.info("[geocpset] %d -> %d control points",
                    count_cps(p4), count_cps(p4b))

        # --- step 6/9: solve camera positions/orientations ---
        p5 = tmp / "project_5_opt.pto"
        # -a = turn each photo (yaw, pitch, roll) until the control points match
        # -m = even out brightness and colour between photos
        # -l = turn the whole panorama so the horizon is level
        run(["autooptimiser", "-a", "-m", "-l", "-o", p5, p4b],
            tmp, "6/9 autooptimiser")

        # --- step 7/9: set 360x180 equirectangular projection ---
        pfin = tmp / "project_final.pto"
        # --projection=2 = equirectangular, the flat 2:1 picture of the whole sphere
        # --fov=360x180 = panorama covers 360 degrees left to right and 180 degrees floor to ceiling
        # --canvas=AUTO = hugin picks the panorama size from the photo resolution, e.g. 10000x5000
        # -o pfin = write the result to pfin, p5 = the project file from autooptimiser
        run(["pano_modify", "--projection=2", "--fov=360x180",
             "--canvas=AUTO", "-o", pfin, p5],
            tmp, "7/9 pano_modify")

        # --- hide photographer's feet in nadir (floor) shot ---
        with Image.open(paths[NADIR_IDX]) as im:
            w, h = im.size
        add_exclude_mask(pfin, NADIR_IDX, nadir_mask_polygon(w, h))

        # --- step 8/9: remap each image into pano projection (TIFFs) with hard edges where its photo ends ---
        # -m TIFF_m = write one TIFF file per photo, each the full panorama size, transparent where the photo is not
        # -o remapped = file names start with "remapped": remapped0000.tif, remapped0001.tif ... remapped0021.tif
        run(["nona", "-m", "TIFF_m", "-o", "remapped", pfin],
            tmp, "8/9 nona")
        # list of those files in order, both .tif and .TIF in case the ending is in capitals
        remapped = sorted(tmp.glob("remapped*.tif")) + sorted(tmp.glob("remapped*.TIF"))
        # empty list = nona made nothing, so stop here and the job becomes "failed"
        if not remapped:
            raise RuntimeError("nona produced no TIFFs")
        logger.info("[nona] %d TIFFs", len(remapped))

        # --- step 9/9: blend remapped TIFFs into one image ---
        blended = tmp / "blended.tif"
        proc = run(["enblend", "-w", "--fine-mask",
            "--primary-seam-generator=nearest-feature-transform",
            "-o", blended] + remapped, tmp, "9/9 enblend")
        bout = proc.stdout + proc.stderr
        groups = bout.count("combining non-overlapping")
        if groups:
            logger.warning("[enblend] %d separate groups", groups)
        else:
            logger.info("[enblend] single coherent group")

        # --- final: TIFF -> JPEG (2:1, flattened to black bg) ---
        flatten(blended, out, quality=JPEG_QUALITY, max_width=canvas_width)
        return out
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
