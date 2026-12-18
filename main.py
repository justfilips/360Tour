import datetime
import json
import logging
import tempfile
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

import jobs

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
    for index, orientation in enumerate(orientations):
        if not isinstance(orientation, dict):
            raise HTTPException(400, f"Orientation {index} needs numeric alpha, beta and gamma")
        for key in ["alpha", "beta", "gamma"]:
            value = orientation.get(key)
            if not isinstance(value, (int, float)):
                raise HTTPException(400, f"Orientation {index} needs numeric alpha, beta and gamma")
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
    paths = []
    for index, photo in enumerate(files):
        photo_path = upload_dir / f"img_{index:02d}.jpg"
        photo_path.write_bytes(photo.file.read())
        paths.append(str(photo_path))

    print(f"[STITCH] {len(files)} files, fov={input_fov}, cam='{cam_label}'", flush=True)

    #date and time now, e.g. "20261210_141500_123456", [:-3] cuts microseconds to milliseconds -> "20261210_141500_123"
    timestamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:-3]
    #where the finished panorama will be saved, e.g. results/panorama_20261210_141500_123.jpg
    out_jpg = RESULTS_DIR / f"panorama_{timestamp}.jpg"

    # each job holds the paths to the uploaded images, the orientations, the fov, the output path and the upload dir
    job_id = jobs.add_job({"paths": paths, "orientations": orients, "fov": input_fov,
                           "canvas_width": CANVAS_WIDTH, "out_jpg": out_jpg, "upload_dir": upload_dir})
    return JSONResponse({"job_id": job_id}, status_code=202) #202 = accepted, the stitch runs later in jobs.py


@app.get("/jobs/{job_id}")
def job_status(job_id: str):
    job = jobs.get_job(job_id)
    if job is None:
        raise HTTPException(404, "Unknown job") #jobs live in memory, so after a restart every id is unknown
    return JSONResponse(job)
