import datetime
import json
import logging
import shutil
import tempfile
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from hugin_stitch import stitch_hugin

logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")

EXPECTED_SHOTS = 22
CANVAS_WIDTH = 8192 #picked as sweet spot, because of file size
MIN_FOV, MAX_FOV = 20, 120 #camera.js sends 22.7-105 degrees, range leaves some margin

app = FastAPI(title="360 Tour")

BASE_DIR = Path(__file__).parent
ASSETS_DIR = BASE_DIR / "assets"
PAGES_DIR = BASE_DIR / "pages"
RESULTS_DIR = BASE_DIR / "results"
RESULTS_DIR.mkdir(exist_ok=True)


@app.get("/")
def landing():
    return FileResponse(PAGES_DIR / "landing.html")


@app.get("/capture")
def capture():
    return FileResponse(PAGES_DIR / "capture.html")


@app.get("/view/{name}")
def view(name: str):
    if not (RESULTS_DIR / f"{name}.jpg").is_file():
        return RedirectResponse("/", status_code=303)
    return FileResponse(PAGES_DIR / "viewer.html")


app.mount("/panoramas", StaticFiles(directory=RESULTS_DIR), name="panoramas")
app.mount("/assets", StaticFiles(directory=ASSETS_DIR), name="assets")


# input:  orientations form field, JSON text sent by capture.js
# output: list of 22 dicts {"alpha", "beta", "gamma"}, one per photo
#         or raises HTTPException 400 if the text is anything else
def parse_orientations(text):
    try:
        orientations = json.loads(text)
    except json.JSONDecodeError:
        raise HTTPException(400, "orientations is not valid JSON") from None #from None hides the original json error
    if not isinstance(orientations, list):
        raise HTTPException(400, "orientations must be a JSON list")
    if len(orientations) != EXPECTED_SHOTS:
        raise HTTPException(400, f"Expected {EXPECTED_SHOTS} orientations, got {len(orientations)}")
    for i, o in enumerate(orientations):
        if not isinstance(o, dict) or not all(isinstance(o.get(k), (int, float)) for k in ("alpha", "beta", "gamma")):
            raise HTTPException(400, f"Orientation {i} needs numeric alpha, beta and gamma")
    return orientations


# input:  fov form field, text like "59.8"
# output: fov as float
#         or raises HTTPException 400 if it is not a number between MIN_FOV and MAX_FOV
def parse_fov(text):
    try:
        fov = float(text)
    except ValueError:
        fov = None
    if fov is None or not MIN_FOV <= fov <= MAX_FOV:
        raise HTTPException(400, f"fov must be a number from {MIN_FOV} to {MAX_FOV}, got '{text}'")
    return fov


@app.post("/stitch/hugin")
def stitch_endpoint(
    files: list[UploadFile] = File(...),
    orientations: str = Form("[]"),
    fov: str = Form(""),
    cam_label: str = Form(""),
):
    if len(files) != EXPECTED_SHOTS:
        raise HTTPException(400, f"Expected {EXPECTED_SHOTS} images, got {len(files)}")
    #check form fields before saving any files or starting hugin
    orients = parse_orientations(orientations)
    input_fov = parse_fov(fov)

    upload_dir = Path(tempfile.mkdtemp(prefix="pano_uploads_"))
    try:
        sorted_files = sorted(files, key=lambda f: f.filename or "")
        paths = []
        for i, f in enumerate(sorted_files):
            name = Path(f.filename or f"{i:04d}.jpg").name
            dst = upload_dir / name
            with open(dst, "wb") as out:
                shutil.copyfileobj(f.file, out)
            paths.append(str(dst))

        n_with = sum(1 for o in (orients or []) if o is not None)
        print(f"[STITCH] {len(files)} files, {n_with} with orientation, "
              f"fov={input_fov}, cam='{cam_label}'", flush=True)

        ts = datetime.datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:-3]
        out_jpg = RESULTS_DIR / f"panorama_{ts}.jpg"

        stitch_hugin(image_paths=paths, output_jpeg=out_jpg,
                     orientations=orients, canvas_width=CANVAS_WIDTH,
                     input_fov=input_fov)

        print(f"\n[PANORAMA SAVED] -> {out_jpg}\n", flush=True)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(500, f"Stitching failed: {exc}") from exc
    finally:
        shutil.rmtree(upload_dir, ignore_errors=True)

    return JSONResponse({
        "panorama_url": f"/panoramas/{out_jpg.name}",
        "view_url": f"/view/{out_jpg.stem}",
    })
