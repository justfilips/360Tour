import datetime
import json
import logging
import os
import secrets
import shutil
import tempfile
from pathlib import Path

from fastapi import Cookie, FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

import hugin_stitch
import jobs

logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")

EXPECTED_SHOTS = 22
CANVAS_WIDTH = 8192  # picked as sweet spot, because of file size
MIN_FOV, MAX_FOV = 20, 120  # camera.js sends 22.7-105 degrees, range leaves some margin

app = FastAPI(title="360 Tour")

BASE_DIR = Path(__file__).parent
ASSETS_DIR = BASE_DIR / "assets"
PAGES_DIR = BASE_DIR / "pages"
RESULTS_DIR = BASE_DIR / "results"
RESULTS_DIR.mkdir(exist_ok=True)

# set before starting the server, e.g. $env:ADMIN_PASSWORD = "kalns123", not set -> "" and nobody can log in
ADMIN_PASSWORD = os.environ.get("ADMIN_PASSWORD", "")
# keys of logged in admins, e.g. {"3f9a1c...e07b"}, in memory, so after a restart everyone logs in again
admin_tokens = set()
# when this server started, e.g. "2026-12-18 21:40:05", jobs from before this time are lost
SERVER_STARTED = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S")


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


# admin_token = key from the browser's cookie, None if the browser has no such cookie
def is_admin(admin_token):
    return admin_token is not None and admin_token in admin_tokens


@app.get("/admin/login")
def admin_login_page():
    return FileResponse(PAGES_DIR / "admin-login.html")


@app.post("/admin/login")
def admin_login(password: str = Form("")):
    # compare_digest takes the same time for every wrong password, so the time can't hint how much of it was right
    if ADMIN_PASSWORD == "" or not secrets.compare_digest(password.encode(), ADMIN_PASSWORD.encode()):
        return RedirectResponse("/admin/login?wrong=1", status_code=303)  # login page shows "Wrong password"
    admin_token = secrets.token_hex(32)  # 64 random characters, nobody can guess it
    admin_tokens.add(admin_token)
    response = RedirectResponse("/admin", status_code=303)
    # browser keeps the key and sends it back with every request,
    # httponly = javascript can't read it, secure = only sent over https, samesite = other sites can't send it
    response.set_cookie("admin_token", admin_token, httponly=True, secure=True, samesite="strict")
    return response


@app.post("/admin/logout")
def admin_logout(admin_token: str | None = Cookie(None)):
    admin_tokens.discard(admin_token)  # discard = remove if it's there, no error if it isn't
    response = RedirectResponse("/admin/login", status_code=303)
    response.delete_cookie("admin_token")
    return response


@app.get("/admin")
def admin_page(admin_token: str | None = Cookie(None)):
    if not is_admin(admin_token):
        return RedirectResponse("/admin/login", status_code=303)
    return FileResponse(PAGES_DIR / "admin.html")


# for the admin data routes: stops the request with 401 if the browser is not logged in
def check_admin(admin_token):
    if not is_admin(admin_token):
        raise HTTPException(401, "Not logged in")


# output: e.g. {"server_started": "2026-12-18 21:40:05", "missing_tools": [],
#         "jobs": {"queued": 0, "running": 1, "done": 5, "failed": 0}, "current_step": "3/9 cpfind",
#         "free_disk_gb": 120.4}
#         or 401 if not logged in
@app.get("/admin/status")
def admin_status(admin_token: str | None = Cookie(None)):
    check_admin(admin_token)
    job_counts = jobs.count_jobs()
    current_step = hugin_stitch.current_step
    if job_counts["running"] == 0:
        current_step = None  # current_step still holds the last job's final step after it ends
    free_bytes = shutil.disk_usage(RESULTS_DIR).free
    return JSONResponse({"server_started": SERVER_STARTED,
                         "missing_tools": hugin_stitch.find_missing_tools(),
                         "jobs": job_counts,
                         "current_step": current_step,
                         "free_disk_gb": round(free_bytes / 1e9, 1)})  # 1e9 bytes = 1 GB


# output: e.g. [{"name": "panorama_20261214_010623_270", "created": "2026-12-14 01:06:23", "size_mb": 7.5}, ...]
#         newest first, or 401 if not logged in
@app.get("/admin/panoramas")
def admin_panoramas(admin_token: str | None = Cookie(None)):
    check_admin(admin_token)
    # names have the upload time in them (panorama_20261214_...), so sorting by name = by time, reverse = newest first
    panorama_paths = sorted(RESULTS_DIR.glob("*.jpg"), reverse=True)
    panoramas = []
    for panorama_path in panorama_paths:
        file_info = panorama_path.stat()  # size and times of the file
        created = datetime.datetime.fromtimestamp(file_info.st_mtime)  # st_mtime = when the file was last written
        panoramas.append({"name": panorama_path.stem,  # stem = file name without .jpg
                          "created": created.strftime("%Y-%m-%d %H:%M:%S"),
                          "size_mb": round(file_info.st_size / 1e6, 1)})  # 1e6 bytes = 1 MB
    return JSONResponse(panoramas)


# input:  name = "panorama_20261214_010623_270"
# output: {"deleted": "panorama_20261214_010623_270"}
#         or 401 if not logged in, 400 if the name points outside results, 404 if there is no such panorama
@app.delete("/admin/panoramas/{name}")
def admin_delete_panorama(name: str, admin_token: str | None = Cookie(None)):
    check_admin(admin_token)
    panorama_path = RESULTS_DIR / f"{name}.jpg"
    # resolve() = full real path with every ".." worked out,
    if panorama_path.resolve().parent != RESULTS_DIR.resolve():
        raise HTTPException(400, "Not a panorama name")
    if not panorama_path.is_file():
        raise HTTPException(404, "No such panorama")
    panorama_path.unlink()  # unlink = delete the file
    logging.info("[ADMIN] deleted %s", panorama_path.name)
    return JSONResponse({"deleted": name})


app.mount("/panoramas", StaticFiles(directory=RESULTS_DIR))
app.mount("/assets", StaticFiles(directory=ASSETS_DIR))


# input:  orientations form field, JSON text sent by capture.js
# output: list of 22 dicts {"yaw", "pitch"}, one per photo
#         or raises HTTPException 400 if the text is anything else
def parse_orientations(text):
    try:
        orientations = json.loads(text)
    except json.JSONDecodeError:
        raise HTTPException(400, "orientations is not valid JSON") from None  # from None hides the original json error
    if not isinstance(orientations, list):
        raise HTTPException(400, "orientations must be a JSON list")
    if len(orientations) != EXPECTED_SHOTS:
        raise HTTPException(400, f"Expected {EXPECTED_SHOTS} orientations, got {len(orientations)}")
    for index, orientation in enumerate(orientations):
        if not isinstance(orientation, dict):
            raise HTTPException(400, f"Orientation {index} needs numeric yaw and pitch")
        for key in ["yaw", "pitch"]:
            value = orientation.get(key)
            if not isinstance(value, (int, float)):
                raise HTTPException(400, f"Orientation {index} needs numeric yaw and pitch")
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
    # check form fields before saving any files or starting hugin
    orients = parse_orientations(orientations)
    input_fov = parse_fov(fov)

    upload_dir = Path(tempfile.mkdtemp(prefix="pano_uploads_"))
    paths = []
    for index, photo in enumerate(files):
        photo_path = upload_dir / f"img_{index:02d}.jpg"
        photo_path.write_bytes(photo.file.read())
        paths.append(str(photo_path))

    print(f"[STITCH] {len(files)} files, fov={input_fov}, cam='{cam_label}'", flush=True)

    # date and time now, e.g. "20261210_141500_123456", [:-3] cuts microseconds to milliseconds -> "20261210_141500_123"
    timestamp = datetime.datetime.now().strftime("%Y%m%d_%H%M%S_%f")[:-3]
    # where the finished panorama will be saved, e.g. results/panorama_20261210_141500_123.jpg
    out_jpg = RESULTS_DIR / f"panorama_{timestamp}.jpg"

    # each job holds the paths to the uploaded images, the orientations, the fov, the output path and the upload dir
    job_id = jobs.add_job({"paths": paths, "orientations": orients, "fov": input_fov,
                           "canvas_width": CANVAS_WIDTH, "out_jpg": out_jpg, "upload_dir": upload_dir})
    return JSONResponse({"job_id": job_id}, status_code=202)  # 202 = accepted, the stitch runs later in jobs.py


@app.get("/jobs/{job_id}")
def job_status(job_id: str):
    job = jobs.get_job(job_id)
    if job is None:
        raise HTTPException(404, "Unknown job")  # jobs live in memory, so after a restart every id is unknown
    return JSONResponse(job)
