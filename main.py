import datetime, json, shutil, tempfile
import logging
from pathlib import Path
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

logging.basicConfig(level=logging.INFO,
                    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")

from hugin_stitch import stitch_hugin

EXPECTED_SHOTS = 22
CANVAS_WIDTH = 8192 #picked as sweet spot, because of size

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


@app.get("/health")
def health():
    return {"status": "ok"}


app.mount("/panoramas", StaticFiles(directory=RESULTS_DIR), name="panoramas")
app.mount("/assets", StaticFiles(directory=ASSETS_DIR), name="assets")


@app.post("/stitch/hugin")
async def stitch_endpoint(
    files: list[UploadFile] = File(...),
    orientations: str = Form("[]"),
    fov: str = Form(""),
    cam_label: str = Form(""),
):
    if len(files) != EXPECTED_SHOTS:
        raise HTTPException(400, f"Expected {EXPECTED_SHOTS} images, got {len(files)}")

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

        try: orients = json.loads(orientations) if orientations else None
        except json.JSONDecodeError: orients = None
        try: input_fov = float(fov) if fov else None
        except ValueError: input_fov = None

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
